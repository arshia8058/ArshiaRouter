import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { Store } from '../db/store.js';
import type { HttpClient } from './http.js';
import { readText } from './http.js';
import type { SettingsService } from './settings.js';
import type { LogService } from './logging.js';
import { redact } from './logging.js';
import { getAdapter } from '../adapters/registry.js';
import { isStreamResponse } from '../adapters/types.js';
import type { AdapterContext, GatewayRequest } from '../adapters/types.js';
import { classifyNetworkError } from '../router/errors.js';
import type { Model, Provider, ProviderKey } from '../types.js';

export type TestMode = 'chat' | 'stream' | 'embeddings' | 'tools';

export interface ModelTestResult {
  id: number;
  ts: number;
  batchId: string | null;
  modelId: number | null;
  providerId: number | null;
  providerName: string;
  upstreamModel: string;
  providerKeyId: number | null;
  mode: TestMode;
  /** HTTP 2xx and a response that parsed. */
  success: boolean;
  /** Response has the expected shape and non-empty content (choices / embedding). */
  valid: boolean;
  httpStatus: number | null;
  latencyMs: number;
  ttfbMs: number | null;
  responseModel: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  output: string | null;
  error: string | null;
}

export interface TestOptions {
  mode?: TestMode;
  prompt?: string;
  maxTokens?: number;
  keyId?: number;
  batchId?: string | null;
}

const DEFAULT_PROMPT = 'Reply with the single word: OK';

/** Tool used by the tool-calling test: a real two-step loop (tool call → tool result → answer). */
export const TEST_TOOL = {
  type: 'function',
  function: {
    name: 'get_current_time',
    description: 'Returns the current UTC time. Always call this tool when asked for the time.',
    parameters: { type: 'object', properties: { timezone: { type: 'string', description: 'IANA timezone, e.g. UTC' } }, required: ['timezone'] }
  }
};
const TOOL_PROMPT = 'What is the current time in UTC? You must call the get_current_time tool with timezone "UTC", then answer in one short sentence.';

/** Remove secrets (including the key that was used) and cap the size of an upstream error body. */
export function sanitizeError(text: string, secret?: string): string {
  let t = text;
  if (secret && secret.length >= 4) t = t.split(secret).join('***');
  t = redact(t).replace(/\s+/g, ' ').trim();
  return t.length > 600 ? `${t.slice(0, 600)}…` : t;
}

function upstreamErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.message ?? j?.error ?? j?.detail;
    if (typeof m === 'string' && m) return m;
    if (m) return JSON.stringify(m);
  } catch {
    /* not json */
  }
  return body || '(empty body)';
}

/**
 * Real model tests: each test sends a real request straight to the model's provider (no routing, no fallback),
 * validates the answer and stores the result in `model_tests` + the model's access status.
 */
export class ModelTestService {
  private ins;

  constructor(
    private readonly db: DB,
    private readonly store: Store,
    private readonly http: HttpClient,
    private readonly settings: SettingsService,
    private readonly logs: LogService
  ) {
    this.ins = db.prepare(
      `INSERT INTO model_tests(ts, batch_id, model_id, provider_id, provider_name, upstream_model, provider_key_id, mode, success, valid, http_status,
        latency_ms, ttfb_ms, response_model, prompt_tokens, completion_tokens, output, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
  }

  newBatchId(): string {
    return crypto.randomBytes(6).toString('hex');
  }

  private pickKey(provider: Provider, keyId?: number): ProviderKey | null | 'none' {
    const keys = this.store.listKeys(provider.id);
    if (keyId) return keys.find((k) => k.id === keyId) ?? 'none';
    const enabled = keys.filter((k) => k.enabled).sort((a, b) => a.priority - b.priority || a.id - b.id);
    if (enabled.length) return enabled[0];
    if (keys.length) return 'none';
    return null; // keyless provider (e.g. local Ollama)
  }

  async testModel(model: Model, opts: TestOptions = {}): Promise<ModelTestResult> {
    const provider = this.store.getProvider(model.providerId);
    if (!provider) throw new Error('provider not found');
    const mode: TestMode = opts.mode ?? (model.category === 'embedding' ? 'embeddings' : 'chat');
    const started = Date.now();
    const base = {
      ts: started,
      batchId: opts.batchId ?? null,
      modelId: model.id || null,
      providerId: provider.id,
      providerName: provider.name,
      upstreamModel: model.upstreamId,
      mode
    };
    // Per-model capability learned from the test: "tools unsupported" is a property of the model,
    // recorded as caps.tools=false (shown in the panel, used by capability routing) — not a provider failure.
    const recordTools = (supported: boolean) => {
      if (mode !== 'tools' || !model.id) return;
      try {
        if (model.caps?.tools !== supported) this.store.updateModel(model.id, { caps: { ...(model.caps ?? {}), tools: supported } });
      } catch {
        /* best effort */
      }
    };
    const fail = (error: string, httpStatus: number | null, keyId: number | null, latency = Date.now() - started) =>
      this.save({ ...base, providerKeyId: keyId, success: false, valid: false, httpStatus, latencyMs: latency, ttfbMs: null, responseModel: null, promptTokens: null, completionTokens: null, output: null, error });

    const adapter = getAdapter(provider.adapter);
    if (!adapter) return fail(`Unknown adapter ${provider.adapter}`, null, null);
    const endpoint = mode === 'embeddings' ? 'embeddings' : 'chat';
    if (!adapter.supports.includes(endpoint)) return fail(`Adapter "${adapter.id}" does not support ${endpoint}`, null, null);
    const key = this.pickKey(provider, opts.keyId);
    if (key === 'none') return fail('No enabled API key for this provider', null, null);
    let apiKey = '';
    try {
      apiKey = key ? this.store.decryptKey(key) : '';
    } catch {
      return fail('Stored provider key cannot be decrypted (secret key changed?)', null, key?.id ?? null);
    }

    const prompt = (opts.prompt ?? '').trim() || (mode === 'tools' ? TOOL_PROMPT : DEFAULT_PROMPT);
    const greq: GatewayRequest =
      mode === 'tools'
        ? { endpoint, model: model.upstreamId, stream: false, json: { model: model.upstreamId, messages: [{ role: 'user', content: prompt }], tools: [TEST_TOOL], tool_choice: 'auto', max_tokens: Math.max(opts.maxTokens ?? 0, 256) } }
        : endpoint === 'embeddings'
        ? { endpoint, model: model.upstreamId, stream: false, json: { model: model.upstreamId, input: prompt } }
        : {
            endpoint,
            model: model.upstreamId,
            stream: mode === 'stream',
            json: { model: model.upstreamId, messages: [{ role: 'user', content: prompt }], max_tokens: opts.maxTokens ?? 16, stream: mode === 'stream' }
          };
    const rs = this.settings.router;
    const ctx: AdapterContext = { provider, apiKey, upstreamModel: model.upstreamId, streamUsage: provider.options?.streamUsage ?? rs.streamUsage };
    let upstreamReq;
    try {
      upstreamReq = adapter.buildRequest(ctx, greq);
    } catch (e) {
      return fail(`Request build failed: ${(e as Error).message}`, null, key?.id ?? null);
    }
    const timeout = provider.timeoutMs > 0 ? provider.timeoutMs : Math.min(rs.requestTimeoutMs, 60_000);
    const controller = new AbortController();
    const hard = setTimeout(() => controller.abort(), timeout + 30_000);
    try {
      const res = await this.http.send(upstreamReq, { headersTimeoutMs: timeout, bodyTimeoutMs: Math.min(rs.streamIdleTimeoutMs, 60_000), signal: controller.signal });
      const ttfb = Date.now() - started;
      if (res.status < 200 || res.status >= 300) {
        const body = await readText(res.body, 64 * 1024).catch(() => '');
        if ((res.status === 400 || res.status === 422) && /(tool|function)/i.test(body) && /(not support|unsupported|not enabled|not available|invalid|unknown|unrecogni)/i.test(body)) recordTools(false);
        return fail(sanitizeError(`HTTP ${res.status}: ${upstreamErrorMessage(body)}`, apiKey), res.status, key?.id ?? null);
      }
      const ct = String(res.headers['content-type'] ?? '');
      const nativeStream = isStreamResponse(adapter, ctx, greq, ct);
      const synthStream = mode === 'stream' && !nativeStream && adapter.isStreamResponse !== undefined;
      if (mode === 'stream' && !synthStream) {
        if (!nativeStream) {
          const body = await readText(res.body, 256 * 1024).catch(() => '');
          return fail(sanitizeError(`Expected an SSE stream but got "${ct || 'no content-type'}": ${body.slice(0, 200)}`, apiKey), res.status, key?.id ?? null);
        }
        const tr = adapter.createStreamTranslator(ctx, greq);
        let out = '';
        let chunks = 0;
        let responseModel: string | null = null;
        let parseErrors = 0;
        const consume = (parts: Array<string | Buffer>) => {
          for (const p of parts) {
            const text = typeof p === 'string' ? p : p.toString('utf8');
            for (const line of text.split('\n')) {
              if (!line.startsWith('data:')) continue;
              const d = line.slice(5).trim();
              if (!d || d === '[DONE]') continue;
              try {
                const j = JSON.parse(d);
                chunks++;
                if (j.model && !responseModel) responseModel = String(j.model);
                const delta = j.choices?.[0]?.delta;
                if (typeof delta?.content === 'string') out += delta.content;
                if (delta?.tool_calls) out += '[tool_call]';
              } catch {
                parseErrors++;
              }
            }
          }
        };
        // Note: a TCP chunk may split an SSE line; translators re-frame complete events, so parse their output.
        for await (const chunk of res.body as AsyncIterable<Buffer>) consume(tr.push(chunk));
        consume(tr.end());
        const latency = Date.now() - started;
        const usage = tr.usage();
        const err = tr.error();
        const valid = !err && chunks > 0 && out.length > 0;
        return this.save({
          ...base, providerKeyId: key?.id ?? null, success: !err, valid, httpStatus: res.status, latencyMs: latency, ttfbMs: ttfb, responseModel,
          promptTokens: usage?.promptTokens ?? null, completionTokens: usage?.completionTokens ?? null, output: out.slice(0, 500),
          error: err ? sanitizeError(`In-stream error: ${err}`, apiKey) : !valid ? `Stream ended without content (${chunks} chunks${parseErrors ? `, ${parseErrors} unparsable` : ''})` : null
        });
      }
      const text = await readText(res.body, 4 * 1024 * 1024);
      const latency = Date.now() - started;
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        return fail(sanitizeError(`Response is not valid JSON: ${text.slice(0, 200)}`, apiKey), res.status, key?.id ?? null, latency);
      }
      if (json?.error && !json.choices && !json.data && !json.content) {
        return fail(sanitizeError(`Upstream returned an error body: ${upstreamErrorMessage(text)}`, apiKey), res.status, key?.id ?? null, latency);
      }
      let out: any;
      try {
        out = adapter.transformResponse(ctx, greq, json);
      } catch (e) {
        return fail(`Response translation failed: ${(e as Error).message}`, res.status, key?.id ?? null, latency);
      }
      const usage = adapter.extractUsage(out);
      let valid = false;
      let output = '';
      let invalidReason = '';
      if (endpoint === 'embeddings') {
        const emb = out?.data?.[0]?.embedding;
        valid = Array.isArray(emb) ? emb.length > 0 : typeof emb === 'string' && emb.length > 0;
        output = valid ? `embedding: ${Array.isArray(emb) ? `${emb.length} dims` : 'base64'}` : '';
        if (!valid) invalidReason = 'Response has no data[0].embedding';
      } else {
        const msg = out?.choices?.[0]?.message;
        const content = typeof msg?.content === 'string' ? msg.content : Array.isArray(msg?.content) ? msg.content.map((p: any) => p?.text ?? '').join('') : '';
        const tools = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
        const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : typeof msg?.reasoning === 'string' ? msg.reasoning : '';
        valid = !!msg && (content.length > 0 || tools || reasoning.length > 0);
        output = content || (tools ? '[tool_calls]' : reasoning ? `[reasoning] ${reasoning}` : '');
        if (!out?.choices?.length) invalidReason = 'Response has no choices';
        else if (!valid) invalidReason = `Empty message (finish_reason: ${out.choices[0]?.finish_reason ?? '?'})`;
      }
      if (mode === 'tools') {
        const msg = out?.choices?.[0]?.message;
        const call = Array.isArray(msg?.tool_calls) ? msg.tool_calls.find((c: any) => c?.function?.name === TEST_TOOL.function.name) : null;
        if (!call) {
          recordTools(false);
          return this.save({
            ...base, providerKeyId: key?.id ?? null, success: true, valid: false, httpStatus: res.status, latencyMs: latency, ttfbMs: ttfb, responseModel: out?.model ?? null,
            promptTokens: usage?.promptTokens ?? null, completionTokens: usage?.completionTokens ?? null, output: output.slice(0, 500),
            error: `The model did not call the tool (finish_reason: ${out?.choices?.[0]?.finish_reason ?? '?'}) — tool calling is not supported or not enabled for this model/provider`
          });
        }
        // step 2: send the tool result back and require a final answer
        const toolResult = JSON.stringify({ utc: new Date(started).toISOString() });
        const greq2: GatewayRequest = {
          endpoint: 'chat', model: model.upstreamId, stream: false,
          json: { ...greq.json, messages: [...(greq.json!.messages as any[]), { role: 'assistant', content: typeof msg.content === 'string' ? msg.content : null, tool_calls: msg.tool_calls }, ...msg.tool_calls.map((c: any) => ({ role: 'tool', tool_call_id: c.id, content: c.id === call.id ? toolResult : '{}' }))] }
        };
        const res2 = await this.http.send(adapter.buildRequest(ctx, greq2), { headersTimeoutMs: timeout, bodyTimeoutMs: Math.min(rs.streamIdleTimeoutMs, 60_000), signal: controller.signal });
        const text2 = await readText(res2.body, 4 * 1024 * 1024);
        const latency2 = Date.now() - started;
        const step1 = `tool_call ${call.function.name}(${String(call.function.arguments).slice(0, 120)})`;
        if (res2.status < 200 || res2.status >= 300) {
          return fail(sanitizeError(`Step 2 (tool result) HTTP ${res2.status}: ${upstreamErrorMessage(text2)} — step 1 OK: ${step1}`, apiKey), res2.status, key?.id ?? null, latency2);
        }
        let out2: any;
        try {
          out2 = adapter.transformResponse(ctx, greq2, JSON.parse(text2));
        } catch (e) {
          return fail(sanitizeError(`Step 2 response could not be parsed: ${(e as Error).message}`, apiKey), res2.status, key?.id ?? null, latency2);
        }
        const m2 = out2?.choices?.[0]?.message;
        const final = typeof m2?.content === 'string' ? m2.content : '';
        const ok2 = final.trim().length > 0;
        recordTools(true);
        const u2 = adapter.extractUsage(out2);
        return this.save({
          ...base, providerKeyId: key?.id ?? null, success: true, valid: ok2, httpStatus: res2.status, latencyMs: latency2, ttfbMs: ttfb, responseModel: out2?.model ?? out?.model ?? null,
          promptTokens: (usage?.promptTokens ?? 0) + (u2?.promptTokens ?? 0) || null, completionTokens: (usage?.completionTokens ?? 0) + (u2?.completionTokens ?? 0) || null,
          output: `${step1} → ${final}`.slice(0, 500), error: ok2 ? null : `Step 2 returned no text after the tool result (finish_reason: ${out2?.choices?.[0]?.finish_reason ?? '?'})`
        });
      }
      return this.save({
        ...base, providerKeyId: key?.id ?? null, success: true, valid, httpStatus: res.status, latencyMs: latency, ttfbMs: ttfb,
        responseModel: typeof out?.model === 'string' ? out.model : typeof json?.model === 'string' ? json.model : null,
        promptTokens: usage?.promptTokens ?? null, completionTokens: usage?.completionTokens ?? null, output: output.slice(0, 500), error: valid ? null : invalidReason
      });
    } catch (e) {
      const ce = classifyNetworkError(e);
      return fail(sanitizeError(`${ce.kind}: ${ce.message}`, apiKey), null, key?.id ?? null);
    } finally {
      clearTimeout(hard);
    }
  }

  /** Run tests with bounded concurrency. */
  async testMany(models: Model[], opts: Omit<TestOptions, 'batchId' | 'keyId'> & { concurrency?: number } = {}) {
    const batchId = this.newBatchId();
    const results: ModelTestResult[] = [];
    let i = 0;
    const worker = async () => {
      while (i < models.length) {
        const m = models[i++];
        try {
          results.push(await this.testModel(m, { ...opts, mode: opts.mode && (opts.mode !== 'embeddings' || m.category === 'embedding') ? opts.mode : undefined, batchId }));
        } catch (e) {
          this.logs.event('warn', 'model-test', `Test of model #${m.id} failed to run: ${(e as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, 8)) }, worker));
    const ok = results.filter((r) => r.success && r.valid).length;
    this.logs.event(ok === results.length ? 'info' : 'warn', 'model-test', `Batch test ${batchId}: ${ok}/${results.length} models OK`);
    return { batchId, results: results.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.upstreamModel.localeCompare(b.upstreamModel)) };
  }

  private save(r: Omit<ModelTestResult, 'id'>): ModelTestResult {
    const info = this.ins.run(
      r.ts, r.batchId, r.modelId, r.providerId, r.providerName, r.upstreamModel, r.providerKeyId, r.mode, r.success ? 1 : 0, r.valid ? 1 : 0, r.httpStatus,
      r.latencyMs, r.ttfbMs, r.responseModel, r.promptTokens, r.completionTokens, r.output, r.error
    );
    if (r.modelId) this.store.setModelTestStatus(r.modelId, r.success && r.valid ? 'ok' : r.success ? 'invalid' : 'error', r.latencyMs, r.error);
    if (r.providerKeyId && (r.success || r.httpStatus === 401 || r.httpStatus === 403)) this.store.recordKeyOutcome(r.providerKeyId, r.success, r.success ? null : `test: ${r.error ?? ''}`.slice(0, 300));
    return { id: Number(info.lastInsertRowid), ...r };
  }

  private map = (r: any): ModelTestResult => ({
    id: r.id,
    ts: r.ts,
    batchId: r.batch_id,
    modelId: r.model_id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    upstreamModel: r.upstream_model,
    providerKeyId: r.provider_key_id,
    mode: r.mode,
    success: !!r.success,
    valid: !!r.valid,
    httpStatus: r.http_status,
    latencyMs: r.latency_ms,
    ttfbMs: r.ttfb_ms,
    responseModel: r.response_model,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    output: r.output,
    error: r.error
  });

  list(q: { modelId?: number; providerId?: number; status?: 'ok' | 'failed'; batchId?: string; search?: string; page: number; pageSize: number }) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.modelId) (where.push('model_id = ?'), args.push(q.modelId));
    if (q.providerId) (where.push('provider_id = ?'), args.push(q.providerId));
    if (q.batchId) (where.push('batch_id = ?'), args.push(q.batchId));
    if (q.status === 'ok') where.push('success = 1 AND valid = 1');
    if (q.status === 'failed') where.push('(success = 0 OR valid = 0)');
    if (q.search) (where.push('(upstream_model LIKE ? OR provider_name LIKE ?)'), args.push(`%${q.search}%`, `%${q.search}%`));
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) c FROM model_tests ${w}`).get(...args) as { c: number }).c;
    const rows = this.db.prepare(`SELECT * FROM model_tests ${w} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`).all(...args, q.pageSize, (q.page - 1) * q.pageSize);
    const agg = this.db.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN success = 1 AND valid = 1 THEN 1 ELSE 0 END) ok, AVG(latency_ms) lat FROM model_tests ${w}`).get(...args) as any;
    return { total, page: q.page, pageSize: q.pageSize, items: rows.map(this.map), summary: { total: agg.n ?? 0, ok: agg.ok ?? 0, avgLatencyMs: Math.round(agg.lat ?? 0) } };
  }

  clear(): number {
    return this.db.prepare('DELETE FROM model_tests').run().changes;
  }
}
