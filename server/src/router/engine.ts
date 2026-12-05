import type { Store } from '../db/store.js';
import type { SettingsService, Strategy } from '../services/settings.js';
import type { HttpClient, HttpResponse } from '../services/http.js';
import { readBuffer, readText } from '../services/http.js';
import type { LogService } from '../services/logging.js';
import { redact } from '../services/logging.js';
import { getAdapter } from '../adapters/registry.js';
import { isStreamResponse } from '../adapters/types.js';
import type { AdapterContext, GatewayRequest, StreamTranslator, Usage } from '../adapters/types.js';
import { CircuitBreakers } from './circuit.js';
import { HealthTracker } from './health.js';
import { SlidingWindowLimiter } from '../security/ratelimit.js';
import { resolveModel, publicModelName } from './resolver.js';
import type { Candidate, RequestFeatures, SkippedCandidate } from './planner.js';
import { planStep } from './planner.js';
import type { ClassifiedError } from './errors.js';
import { classifyHttpError, classifyNetworkError, openAIError } from './errors.js';
import { rejectedParams } from '../adapters/common.js';
import type { OpenAIErrorBody } from './errors.js';
import { sseData } from '../adapters/sse.js';
import type { AttemptTrace } from '../types.js';

export interface ExecMeta {
  providerId: number | null;
  providerName: string | null;
  providerKeyId: number | null;
  resolvedModel: string | null;
  attempts: number;
  retries: number;
  fallbacks: number;
  usage: Usage | null;
  tokensEstimated: boolean;
  ttfbMs: number | null;
  cost: number;
  error: string | null;
  statusCode: number;
  success: boolean;
  /** Every upstream attempt in order (provider, model, outcome). */
  trail: AttemptTrace[];
  comboId: number | null;
  comboName: string | null;
}

export type ExecResult =
  | { kind: 'json'; status: number; body: any; headers: Record<string, string>; meta: ExecMeta }
  | { kind: 'binary'; status: number; contentType: string; body: Buffer; headers: Record<string, string>; meta: ExecMeta }
  | {
      kind: 'stream';
      status: number;
      contentType: string;
      headers: Record<string, string>;
      /** Yields output chunks; when it completes `meta` is final. */
      stream: AsyncGenerator<string | Buffer, void, unknown>;
      meta: ExecMeta;
    }
  | { kind: 'error'; status: number; body: OpenAIErrorBody; headers: Record<string, string>; meta: ExecMeta };

export interface ExecOptions {
  signal: AbortSignal;
  /** Called once the final meta is known (after the stream finishes for streams). */
  onComplete?: (meta: ExecMeta) => void;
}

export interface RoutePreview {
  model: string;
  notFound: boolean;
  combo: { id: number; name: string; failover: string; retries: number | null; timeoutMs: number } | null;
  steps: Array<{ label: string; source: string; strategy: string; comboIndex?: number; candidates: Array<{ provider: string; model: string; key: string | null; circuit: string; virtual: boolean }> }>;
  skipped: SkippedCandidate[];
}

const MAX_NON_STREAM_BYTES = 64 * 1024 * 1024;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function estimateTokens(chars: number): number {
  return Math.max(0, Math.ceil(chars / 4));
}

function requestChars(req: GatewayRequest): number {
  const j = req.json;
  if (!j) return 0;
  let n = 0;
  const add = (c: any) => {
    if (typeof c === 'string') n += c.length;
    else if (Array.isArray(c)) for (const p of c) if (p?.type === 'text' && typeof p.text === 'string') n += p.text.length;
  };
  if (Array.isArray(j.messages)) for (const m of j.messages) add(m?.content);
  if (typeof j.prompt === 'string') n += j.prompt.length;
  if (typeof j.input === 'string') n += j.input.length;
  else if (Array.isArray(j.input)) for (const i of j.input) typeof i === 'string' ? (n += i.length) : add(i?.content);
  return n;
}

export function requestFeatures(req: GatewayRequest): RequestFeatures {
  const j = req.json ?? {};
  let vision = false;
  if (Array.isArray(j.messages)) {
    for (const m of j.messages) {
      if (Array.isArray(m?.content) && m.content.some((p: any) => p?.type === 'image_url' || p?.type === 'input_image')) {
        vision = true;
        break;
      }
    }
  }
  return {
    endpoint: req.endpoint,
    stream: req.stream,
    tools: Array.isArray(j.tools) && j.tools.length > 0,
    vision
  };
}

export class RouterEngine {
  readonly circuits: CircuitBreakers;
  readonly health = new HealthTracker();
  readonly limiter = new SlidingWindowLimiter(60_000);
  /** healthId -> cooldown-until timestamp (rate limit / quota / auth). */
  readonly cooldowns = new Map<number, number>();
  private rrCounters = new Map<string, number>();
  private inflight = 0;

  constructor(
    private readonly store: Store,
    private readonly settings: SettingsService,
    private readonly http: HttpClient,
    private readonly logs: LogService
  ) {
    this.circuits = new CircuitBreakers(
      () => {
        const r = this.settings.router;
        return { failureThreshold: r.circuitFailureThreshold, openMs: r.circuitOpenMs, maxOpenMs: r.circuitMaxOpenMs, halfOpenProbes: r.circuitHalfOpenProbes };
      },
      (id, from, to, reason) => {
        const level = to === 'open' ? 'warn' : 'info';
        this.logs.event(level, 'circuit', `Circuit ${id}: ${from} → ${to}`, { id, from, to, reason });
      }
    );
    // restore persisted cooldowns
    for (const k of store.snapshot().keys) if (k.cooldownUntil && k.cooldownUntil > Date.now()) this.cooldowns.set(k.id, k.cooldownUntil);
  }

  get inflightCount() {
    return this.inflight;
  }

  /** Sweep idle structures (called periodically). */
  sweep() {
    this.limiter.sweep();
    const now = Date.now();
    for (const [k, v] of this.cooldowns) if (v <= now) this.cooldowns.delete(k);
    if (this.rrCounters.size > 10_000) this.rrCounters.clear();
  }

  private plan(req: GatewayRequest, commit: boolean) {
    const snap = this.store.snapshot();
    const rs = this.settings.router;
    const resolution = resolveModel(req.model, snap, {
      modelFallback: rs.modelFallbackEnabled,
      unknownModel: { mode: rs.unknownModelRouting, provider: rs.unknownModelProvider }
    });
    const features = requestFeatures(req);
    const skipped: SkippedCandidate[] = [];
    const deps = {
      snap,
      circuits: this.circuits,
      health: this.health,
      limiter: this.limiter,
      cooldowns: this.cooldowns,
      rrCounters: this.rrCounters,
      defaultStrategy: rs.strategy as Strategy,
      skipCapabilityMismatch: rs.skipCapabilityMismatch,
      commit
    };
    let steps = resolution.steps;
    if (!rs.fallbackEnabled) steps = steps.filter((s) => s.source !== 'fallback');
    // combo with failover=none: only the primary target (its keys/retries) may be used
    if (resolution.combo?.failover === 'none') steps = steps.filter((s) => (s.comboIndex ?? 0) === 0);
    const planned = steps.map((s, i) => ({ step: s, candidates: planStep(s, i, features, deps, skipped) }));
    return { resolution, planned, skipped };
  }

  preview(req: GatewayRequest): RoutePreview {
    const { resolution, planned, skipped } = this.plan(req, false);
    return {
      model: req.model,
      notFound: resolution.notFound,
      combo: resolution.combo
        ? { id: resolution.combo.id, name: resolution.combo.name, failover: resolution.combo.failover, retries: resolution.combo.retries, timeoutMs: resolution.combo.timeoutMs }
        : null,
      steps: planned.map(({ step, candidates }) => ({
        label: step.label,
        source: step.source,
        comboIndex: step.comboIndex,
        strategy: step.strategy ?? this.settings.router.strategy,
        candidates: candidates.map((c) => ({
          provider: c.provider.name,
          model: c.model.upstreamId,
          key: c.key?.label ?? null,
          circuit: this.circuits.state(c.circuitId),
          virtual: c.virtual
        }))
      })),
      skipped
    };
  }

  private newMeta(): ExecMeta {
    return {
      providerId: null, providerName: null, providerKeyId: null, resolvedModel: null, attempts: 0, retries: 0, fallbacks: 0,
      usage: null, tokensEstimated: false, ttfbMs: null, cost: 0, error: null, statusCode: 0, success: false, trail: [], comboId: null, comboName: null
    };
  }

  private computeCost(c: Candidate, u: Usage | null): number {
    if (!u) return 0;
    const pi = c.model.priceInput ?? 0;
    const po = c.model.priceOutput ?? 0;
    return (u.promptTokens * pi + u.completionTokens * po) / 1_000_000;
  }

  private onFailure(c: Candidate, err: ClassifiedError) {
    const rs = this.settings.router;
    const now = Date.now();
    let cooldown: number | null = null;
    if (err.kind === 'rate_limit') cooldown = now + (err.retryAfterMs ?? rs.rateLimitCooldownMs);
    else if (err.kind === 'quota') cooldown = now + Math.max(err.retryAfterMs ?? 0, rs.quotaCooldownMs);
    if (cooldown && cooldown > now) this.cooldowns.set(c.healthId, cooldown);
    if (err.kind === 'auth') this.circuits.trip(c.circuitId, rs.authCooldownMs, err.message);
    else if (err.countsForCircuit) this.circuits.failure(c.circuitId, err.message);
    else this.circuits.release(c.circuitId);
    if (err.kind !== 'client') this.health.fail(c.healthId);
    if (c.key) this.store.recordKeyOutcome(c.key.id, false, `${err.status} ${err.message}`, cooldown);
    if (err.kind !== 'client') {
      this.logs.event(err.kind === 'auth' || err.kind === 'quota' ? 'warn' : 'info', 'upstream', `${c.provider.name}/${c.model.upstreamId}: ${err.kind} (${err.status}) ${err.message}`, {
        providerId: c.provider.id,
        keyId: c.key?.id ?? null,
        kind: err.kind,
        status: err.status
      });
    }
  }

  private onSuccess(c: Candidate, latency: number, ttfb: number | null) {
    this.circuits.success(c.circuitId);
    this.health.ok(c.healthId, latency, ttfb);
    this.cooldowns.delete(c.healthId);
    if (c.key) this.store.recordKeyOutcome(c.key.id, true);
  }

  async execute(req: GatewayRequest, opts: ExecOptions): Promise<ExecResult> {
    this.inflight++;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        this.inflight--;
      }
    };
    try {
      const result = await this.run(req, opts, release);
      if (result.kind !== 'stream') {
        release();
        opts.onComplete?.(result.meta);
      }
      return result;
    } catch (e) {
      release();
      throw e;
    }
  }

  private async run(req: GatewayRequest, opts: ExecOptions, release: () => void): Promise<ExecResult> {
    const rs = this.settings.router;
    const meta = this.newMeta();
    const { resolution, planned, skipped } = this.plan(req, true);
    const startedAt = Date.now();
    const combo = resolution.combo ?? null;
    if (combo) {
      meta.comboId = combo.id;
      meta.comboName = combo.name;
    }
    const maxRetries = combo && combo.retries != null ? combo.retries : rs.maxRetriesPerCandidate;
    const timeoutOverride = combo && combo.timeoutMs > 0 ? combo.timeoutMs : 0;

    if (resolution.notFound) {
      meta.statusCode = 404;
      meta.error = `model_not_found: ${req.model}`;
      return { kind: 'error', status: 404, body: openAIError(404, `The model '${req.model}' does not exist or is not configured on this router.`, 'model_not_found'), headers: {}, meta };
    }
    const queue = planned.flatMap((p) => p.candidates);
    // a combo is an explicit, ordered failover list: every listed candidate may be tried (bounded)
    const maxAttempts = combo ? Math.min(100, Math.max(rs.maxAttempts, queue.length * (maxRetries + 1))) : rs.maxAttempts;
    if (!queue.length) {
      meta.statusCode = 503;
      const reason = skipped.length ? skipped.map((s) => `${s.provider}/${s.model}${s.key ? ` [${s.key}]` : ''}: ${s.reason}`).slice(0, 5).join('; ') : 'no candidates';
      meta.error = `no_available_provider: ${reason}`;
      const soonest = [...this.cooldowns.values()].filter((v) => v > Date.now()).sort((a, b) => a - b)[0];
      const headers: Record<string, string> = {};
      if (soonest) headers['retry-after'] = String(Math.ceil((soonest - Date.now()) / 1000));
      return { kind: 'error', status: 503, body: openAIError(503, `No available provider for model '${req.model}'. ${reason}`, 'no_available_provider'), headers, meta };
    }

    let lastErr: ClassifiedError | null = null;
    let lastCandidate: Candidate | null = null;
    let candidatesTried = 0;

    for (const c of queue) {
      if (opts.signal.aborted) break;
      if (meta.attempts >= maxAttempts) break;
      // a previous attempt in this request may have opened this circuit / put the key on cool-down
      if (candidatesTried > 0) {
        if (!this.circuits.canAttempt(c.circuitId)) continue;
        const cd = this.cooldowns.get(c.healthId);
        if (cd && cd > Date.now()) continue;
      }
      if (candidatesTried > 0) meta.fallbacks++;
      candidatesTried++;
      const adapter = getAdapter(c.provider.adapter)!;
      let apiKey = '';
      try {
        apiKey = c.key ? this.store.decryptKey(c.key) : '';
      } catch {
        lastErr = { kind: 'auth', status: 500, message: 'Stored provider key cannot be decrypted (secret key changed?)', retrySame: false, failover: true, countsForCircuit: false };
        lastCandidate = c;
        continue;
      }
      const ctx: AdapterContext = {
        provider: c.provider,
        apiKey,
        upstreamModel: c.model.upstreamId,
        streamUsage: c.provider.options?.streamUsage ?? rs.streamUsage,
        dropParams: new Set(this.learnedParams(c))
      };
      const pr = c.provider.options?.retry;
      const candRetries = combo && combo.retries != null ? maxRetries : pr?.attempts ?? maxRetries;
      const backoffBase = pr?.backoffMs ?? rs.retryBackoffMs;
      let paramStrips = 0;

      for (let attempt = 0; attempt <= candRetries; attempt++) {
        if (opts.signal.aborted || meta.attempts >= maxAttempts + paramStrips) break;
        if (attempt > 0) {
          meta.retries++;
          const backoff = Math.min(rs.retryBackoffMaxMs, backoffBase * 2 ** (attempt - 1));
          const jitter = Math.random() * backoff * 0.3;
          await sleep(backoff + jitter, opts.signal);
          if (opts.signal.aborted) break;
          if (!this.circuits.canAttempt(c.circuitId)) break;
        }
        meta.attempts++;
        lastCandidate = c;
        const t0 = Date.now();
        const outcome = await this.attempt(c, ctx, req, opts, meta, startedAt, release, timeoutOverride);
        const trace: AttemptTrace = { provider: c.provider.name, model: c.model.upstreamId, key: c.key?.label ?? null, status: 200, kind: 'ok', ms: Date.now() - t0 };
        if (outcome.result) {
          meta.trail.push(trace);
          return outcome.result;
        }
        lastErr = outcome.error!;
        meta.trail.push({ ...trace, status: lastErr.status, kind: lastErr.kind, error: lastErr.message.slice(0, 300) });
        if (opts.signal.aborted) break;
        // The upstream rejected specific request fields (picky OpenAI-compatible relays answer 400 to e.g.
        // `reasoning_effort` that Hermes Agent sends by default): retry once without them and remember it
        // for this provider/model. Rejected before any output, so the retry is safe; bounded to 2 per candidate.
        if ((lastErr.status === 400 || lastErr.status === 422) && req.json && paramStrips < 2) {
          const names = rejectedParams(`${lastErr.message}\n${lastErr.upstreamBody ?? ''}`, req.json, ctx.dropParams);
          if (names.length) {
            for (const n of names) ctx.dropParams!.add(n);
            this.learnParams(c, names);
            paramStrips++;
            attempt--;
            continue;
          }
        }
        // combo policy "any": a 4xx from one model must not stop the combo — move on to the next target
        if (combo?.failover === 'any' && lastErr.kind === 'client') break;
        if (!lastErr.failover && !lastErr.retrySame) {
          // client error: identical for every provider
          return this.errorResult(lastErr, c, meta);
        }
        if (!lastErr.retrySame) break;
      }
      if (lastErr && !lastErr.failover && !(combo?.failover === 'any' && lastErr.kind === 'client')) break;
    }

    if (opts.signal.aborted) {
      meta.statusCode = 499;
      meta.error = 'client_closed_request';
      return { kind: 'error', status: 499, body: openAIError(499, 'Client closed request', 'client_closed'), headers: {}, meta };
    }
    if (lastErr && lastCandidate) return this.errorResult(lastErr, lastCandidate, meta, true);
    meta.statusCode = 503;
    meta.error = 'all_candidates_unavailable';
    return { kind: 'error', status: 503, body: openAIError(503, `All providers for '${req.model}' are currently unavailable.`, 'all_providers_unavailable'), headers: {}, meta };
  }

  /** Params each provider/model rejected (learned from upstream 400s), kept for 6 h, bounded. */
  private readonly paramMemory = new Map<string, { names: Set<string>; until: number }>();

  private learnedParams(c: Candidate): string[] {
    const k = `${c.provider.id}:${c.model.upstreamId}`;
    const e = this.paramMemory.get(k);
    if (!e) return [];
    if (e.until < Date.now()) {
      this.paramMemory.delete(k);
      return [];
    }
    return [...e.names];
  }

  private learnParams(c: Candidate, names: string[]) {
    const k = `${c.provider.id}:${c.model.upstreamId}`;
    const e = this.paramMemory.get(k) ?? { names: new Set<string>(), until: 0 };
    for (const n of names) e.names.add(n);
    e.until = Date.now() + 6 * 3600_000;
    this.paramMemory.delete(k);
    this.paramMemory.set(k, e);
    while (this.paramMemory.size > 1000) this.paramMemory.delete(this.paramMemory.keys().next().value!);
    this.logs?.event?.('info', 'router', `Provider "${c.provider.name}" rejected ${names.join(', ')} for ${c.model.upstreamId}; retrying without (remembered 6 h)`);
  }

  private errorResult(err: ClassifiedError, c: Candidate, meta: ExecMeta, exhausted = false): ExecResult {
    meta.providerId = c.provider.id;
    meta.providerName = c.provider.name;
    meta.providerKeyId = c.key?.id ?? null;
    meta.resolvedModel = publicModelName(c.provider, c.model);
    meta.statusCode = err.status;
    meta.error = `${err.kind}: ${err.message}`;
    let status = err.status;
    // never leak upstream auth failures as client auth failures
    if (err.kind === 'auth') status = 502;
    if (err.kind === 'ssrf') status = 502;
    if (status < 400 || status > 599) status = 502;
    const code = err.kind === 'client' ? 'upstream_invalid_request' : exhausted ? 'all_providers_failed' : err.kind;
    // upstream bodies are forwarded to the client: strip anything that looks like a credential first
    const safe = redact(err.message).slice(0, 2000);
    const msg = err.kind === 'client' ? safe : `${exhausted ? 'All providers failed. ' : ''}Last error from upstream (${err.kind}): ${safe}`;
    const headers: Record<string, string> = {};
    if (err.retryAfterMs && (status === 429 || status === 503)) headers['retry-after'] = String(Math.ceil(err.retryAfterMs / 1000));
    return { kind: 'error', status, body: openAIError(status, msg, code), headers, meta };
  }

  private async attempt(
    c: Candidate,
    ctx: AdapterContext,
    req: GatewayRequest,
    opts: ExecOptions,
    meta: ExecMeta,
    startedAt: number,
    release: () => void,
    timeoutOverride = 0
  ): Promise<{ result?: ExecResult; error?: ClassifiedError }> {
    const rs = this.settings.router;
    const adapter = getAdapter(c.provider.adapter)!;
    let upstreamReq;
    try {
      upstreamReq = adapter.buildRequest(ctx, req);
    } catch (e) {
      return { error: { kind: 'client', status: 400, message: (e as Error).message, retrySame: false, failover: true, countsForCircuit: false } };
    }
    this.circuits.begin(c.circuitId);
    this.health.start(c.healthId);
    this.limiter.hit(`p${c.provider.id}`);
    if (c.key) this.limiter.hit(`k${c.key.id}`);
    const t0 = Date.now();
    const headersTimeout = timeoutOverride > 0 ? timeoutOverride : c.provider.timeoutMs > 0 ? c.provider.timeoutMs : rs.requestTimeoutMs;
    let res: HttpResponse;
    try {
      res = await this.http.send(upstreamReq, { headersTimeoutMs: headersTimeout, bodyTimeoutMs: rs.streamIdleTimeoutMs, signal: opts.signal });
    } catch (e) {
      this.health.end(c.healthId);
      if (opts.signal.aborted) {
        this.circuits.release(c.circuitId);
        return { error: { kind: 'transient', status: 499, message: 'aborted', retrySame: false, failover: false, countsForCircuit: false } };
      }
      const err = classifyNetworkError(e);
      this.onFailure(c, err);
      return { error: err };
    }

    if (res.status < 200 || res.status >= 300) {
      let text = '';
      try {
        text = await readText(res.body, 64 * 1024);
      } catch {
        /* ignore */
      }
      this.health.end(c.healthId);
      const err = classifyHttpError(res.status, text, res.headers);
      this.onFailure(c, err);
      return { error: err };
    }

    const ttfb = Date.now() - t0;
    const fill = () => {
      meta.providerId = c.provider.id;
      meta.providerName = c.provider.name;
      meta.providerKeyId = c.key?.id ?? null;
      meta.resolvedModel = publicModelName(c.provider, c.model);
      meta.ttfbMs = ttfb;
      meta.statusCode = 200;
    };
    const respHeaders = (): Record<string, string> => ({
      'x-arshiarouter-provider': headerSafe(c.provider.name),
      'x-arshiarouter-model': headerSafe(c.model.upstreamId),
      'x-arshiarouter-attempts': String(meta.attempts),
      ...(meta.comboName ? { 'x-arshiarouter-combo': headerSafe(meta.comboName) } : {})
    });
    const ct = String(res.headers['content-type'] ?? '');

    // ---------- binary passthrough (audio speech) ----------
    if (req.endpoint === 'speech') {
      try {
        const buf = await readBuffer(res.body, MAX_NON_STREAM_BYTES);
        this.health.end(c.healthId);
        this.onSuccess(c, Date.now() - t0, ttfb);
        fill();
        meta.success = true;
        meta.usage = { promptTokens: estimateTokens(requestChars(req)), completionTokens: 0 };
        meta.tokensEstimated = true;
        return { result: { kind: 'binary', status: 200, contentType: ct || 'audio/mpeg', body: buf, headers: respHeaders(), meta } };
      } catch (e) {
        this.health.end(c.healthId);
        const err = classifyNetworkError(e);
        this.onFailure(c, err);
        return { error: err };
      }
    }

    // ---------- streaming ----------
    if (isStreamResponse(adapter, ctx, req, ct)) {
      const translator: StreamTranslator = adapter.createStreamTranslator(ctx, req);
      const iterator = (res.body as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
      // Peek the first chunk so connection failures before any byte can still fail over.
      let first: IteratorResult<Buffer>;
      try {
        first = await iterator.next();
      } catch (e) {
        this.health.end(c.healthId);
        if (opts.signal.aborted) {
          this.circuits.release(c.circuitId);
          return { error: { kind: 'transient', status: 499, message: 'aborted', retrySame: false, failover: false, countsForCircuit: false } };
        }
        const err = classifyNetworkError(e);
        this.onFailure(c, err);
        return { error: err };
      }
      const firstOut = first.done ? translator.end() : translator.push(first.value);
      if (translator.error() && translator.outputChars() === 0) {
        res.body.destroy();
        this.health.end(c.healthId);
        const err: ClassifiedError = { kind: 'transient', status: 502, message: `In-stream error: ${translator.error()}`, retrySame: true, failover: true, countsForCircuit: true };
        this.onFailure(c, err);
        return { error: err };
      }
      fill();
      const self = this;
      const promptEstimate = estimateTokens(requestChars(req));
      const stream = (async function* () {
        let ok = true;
        let errMsg: string | null = null;
        try {
          for (const o of firstOut) yield o;
          if (!first.done) {
            while (true) {
              const n = await iterator.next();
              if (n.done) break;
              for (const o of translator.push(n.value)) yield o;
            }
            for (const o of translator.end()) yield o;
          }
          if (translator.error()) {
            ok = false;
            errMsg = translator.error();
          }
        } catch (e) {
          ok = false;
          if (opts.signal.aborted) errMsg = 'client_closed_request';
          else {
            const err = classifyNetworkError(e);
            errMsg = err.message;
            // tell the client the stream broke (cannot fail over after first byte)
            yield sseData({ error: { message: `Upstream stream interrupted: ${err.message}`, type: 'api_error', code: 'stream_interrupted' } });
          }
        } finally {
          try {
            res.body.destroy();
          } catch {
            /* ignore */
          }
          self.health.end(c.healthId);
          const latency = Date.now() - t0;
          const usage = translator.usage();
          if (usage) meta.usage = usage;
          else {
            meta.usage = { promptTokens: promptEstimate, completionTokens: estimateTokens(translator.outputChars()) };
            meta.tokensEstimated = true;
          }
          meta.cost = self.computeCost(c, meta.usage);
          if (ok) {
            self.onSuccess(c, latency, ttfb);
            meta.success = true;
          } else if (errMsg === 'client_closed_request') {
            // client went away mid-stream: not the provider's fault
            self.circuits.release(c.circuitId);
            meta.success = false;
            meta.statusCode = 499;
            meta.error = errMsg;
          } else {
            self.onFailure(c, { kind: 'transient', status: 502, message: errMsg ?? 'stream error', retrySame: false, failover: false, countsForCircuit: true });
            meta.success = false;
            meta.statusCode = 502;
            meta.error = `stream_error: ${errMsg}`;
          }
          release();
          opts.onComplete?.(meta);
        }
      })();
      return {
        result: {
          kind: 'stream',
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          headers: respHeaders(),
          stream,
          meta
        }
      };
    }

    // ---------- non-streaming JSON ----------
    let buf: Buffer;
    try {
      buf = await readBuffer(res.body, MAX_NON_STREAM_BYTES);
    } catch (e) {
      this.health.end(c.healthId);
      if (opts.signal.aborted) {
        this.circuits.release(c.circuitId);
        return { error: { kind: 'transient', status: 499, message: 'aborted', retrySame: false, failover: false, countsForCircuit: false } };
      }
      const err = classifyNetworkError(e);
      this.onFailure(c, err);
      return { error: err };
    }
    this.health.end(c.healthId);
    let json: any;
    try {
      json = JSON.parse(buf.toString('utf8'));
    } catch {
      if (req.stream || !ct.includes('json')) {
        // upstream ignored our expectations; pass the body through as-is
        this.onSuccess(c, Date.now() - t0, ttfb);
        fill();
        meta.success = true;
        meta.usage = { promptTokens: estimateTokens(requestChars(req)), completionTokens: estimateTokens(buf.length) };
        meta.tokensEstimated = true;
        return { result: { kind: 'binary', status: 200, contentType: ct || 'application/octet-stream', body: buf, headers: respHeaders(), meta } };
      }
      const err: ClassifiedError = { kind: 'transient', status: 502, message: 'Upstream returned invalid JSON', retrySame: true, failover: true, countsForCircuit: true };
      this.onFailure(c, err);
      return { error: err };
    }
    if (json && typeof json === 'object' && json.error && !json.choices && !json.data && !json.output) {
      const err = classifyHttpError(502, JSON.stringify(json));
      err.kind = 'transient';
      err.retrySame = true;
      err.failover = true;
      err.countsForCircuit = true;
      this.onFailure(c, err);
      return { error: err };
    }
    let out: any;
    try {
      out = adapter.transformResponse(ctx, req, json);
    } catch (e) {
      const err: ClassifiedError = { kind: 'transient', status: 502, message: `Response translation failed: ${(e as Error).message}`, retrySame: false, failover: true, countsForCircuit: true };
      this.onFailure(c, err);
      return { error: err };
    }
    this.onSuccess(c, Date.now() - t0, ttfb);
    fill();
    meta.success = true;
    const usage = adapter.extractUsage(out);
    if (usage) meta.usage = usage;
    else {
      meta.usage = { promptTokens: estimateTokens(requestChars(req)), completionTokens: estimateTokens(JSON.stringify(out?.choices ?? '').length) };
      meta.tokensEstimated = true;
    }
    meta.cost = this.computeCost(c, meta.usage);
    if (req.stream && out && typeof out === 'object' && out.choices) {
      // client asked for a stream but upstream answered JSON: synthesise a minimal SSE stream
      const chunk = {
        id: out.id,
        object: 'chat.completion.chunk',
        created: out.created,
        model: out.model,
        choices: (out.choices as any[]).map((ch: any) => ({ index: ch.index ?? 0, delta: ch.message ?? {}, finish_reason: ch.finish_reason ?? 'stop' }))
      };
      const parts = [sseData(chunk)];
      if (out.usage) parts.push(sseData({ id: out.id, object: 'chat.completion.chunk', created: out.created, model: out.model, choices: [], usage: out.usage }));
      parts.push('data: [DONE]\n\n');
      const stream = (async function* () {
        try {
          for (const p of parts) yield p;
        } finally {
          release();
          opts.onComplete?.(meta);
        }
      })();
      return { result: { kind: 'stream', status: 200, contentType: 'text/event-stream; charset=utf-8', headers: respHeaders(), stream, meta } };
    }
    return { result: { kind: 'json', status: 200, body: out, headers: respHeaders(), meta } };
  }
}

/** HTTP header values must be visible ASCII: percent-encode anything else (e.g. Persian provider names). */
function headerSafe(v: string): string {
  return /^[\x20-\x7e]*$/.test(v) ? v : encodeURIComponent(v);
}
