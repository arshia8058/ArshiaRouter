import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { once } from 'node:events';
import type { AppContext } from '../context.js';
import type { Endpoint, GatewayRequest } from '../adapters/types.js';
import { openAIError } from '../router/errors.js';
import { readMultipartField } from '../adapters/multipart.js';
import { modelAllowed } from '../services/apikeys.js';
import type { ExecMeta, ExecResult } from '../router/engine.js';
import type { ApiKey, Model } from '../types.js';
import { providerSlug } from '../db/store.js';

const ROUTES: Array<{ path: string; endpoint: Endpoint }> = [
  { path: '/chat/completions', endpoint: 'chat' },
  { path: '/completions', endpoint: 'completions' },
  { path: '/embeddings', endpoint: 'embeddings' },
  { path: '/responses', endpoint: 'responses' },
  { path: '/images/generations', endpoint: 'images' },
  { path: '/audio/speech', endpoint: 'speech' },
  { path: '/audio/transcriptions', endpoint: 'transcriptions' },
  { path: '/audio/translations', endpoint: 'translations' }
];

/**
 * Every OpenAI endpoint is served both under /v1 and at the root. Clients differ in whether the
 * configured base URL includes /v1 (Hermes Agent probes `{base}/models` first and then appends
 * `/chat/completions` to the saved base verbatim), and before v1.4 the root paths fell through
 * to the panel's SPA fallback: GET /models answered 200 text/html, POST /chat/completions a
 * plain-text 404 — so such clients "could not see any model".
 */
export const GATEWAY_PREFIXES = ['/v1', ''] as const;
const ROOT_API = /^\/(models|chat\/completions|completions|embeddings|responses|images\/generations|audio\/(speech|transcriptions|translations))(\/|\?|$)/;

/** True for URLs handled by the OpenAI-compatible gateway (CORS, OpenAI-shaped errors). */
export function isGatewayUrl(url: string): boolean {
  return url === '/v1' || url.startsWith('/v1/') || url.startsWith('/v1?') || ROOT_API.test(url);
}

/**
 * OpenRouter-style metadata for a catalog model, only for what is actually known (synced from the
 * provider or set by the admin). Hermes Agent reads `context_length` / `max_completion_tokens` from
 * `/models` to size its context window — without it, it assumes 256K and overflows small models.
 */
export function modelMeta(m: Model): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const caps = m.caps ?? {};
  if (m.contextLength && m.contextLength > 0) {
    out.context_length = m.contextLength;
    out.top_provider = { context_length: m.contextLength };
  }
  const capabilities: Record<string, boolean> = {};
  for (const k of ['streaming', 'tools', 'vision', 'reasoning', 'json', 'embeddings'] as const) if (typeof caps[k] === 'boolean') capabilities[k] = caps[k]!;
  if (Object.keys(capabilities).length) out.capabilities = capabilities;
  if (m.category === 'chat') {
    out.architecture = { input_modalities: caps.vision ? ['text', 'image'] : ['text'], output_modalities: ['text'] };
    const params = ['max_tokens', 'temperature', 'top_p', 'stop'];
    if (caps.tools) params.push('tools', 'tool_choice');
    if (caps.reasoning) params.push('reasoning', 'reasoning_effort');
    if (caps.json) params.push('response_format');
    if (caps.tools !== undefined || caps.reasoning !== undefined) out.supported_parameters = params;
  }
  if (m.priceInput != null || m.priceOutput != null) {
    // panel prices are per 1M tokens; OpenRouter publishes per-token strings
    out.pricing = { prompt: String((m.priceInput ?? 0) / 1e6), completion: String((m.priceOutput ?? 0) / 1e6) };
  }
  return out;
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (typeof h === 'string' && /^bearer\s+/i.test(h)) return h.replace(/^bearer\s+/i, '').trim() || null;
  const x = req.headers['x-api-key'];
  if (typeof x === 'string' && x.trim()) return x.trim();
  return null;
}

function sendError(reply: FastifyReply, status: number, message: string, code: string, headers: Record<string, string> = {}) {
  for (const [k, v] of Object.entries(headers)) reply.header(k, v);
  return reply.code(status).send(openAIError(status, message, code));
}

export function registerGateway(app: FastifyInstance, ctx: AppContext) {
  const { engine, apiKeys, settings, logs, store, comboRuns } = ctx;

  app.register(async (scope) => {
    scope.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: settings.general.maxRequestBodyMb * 1024 * 1024 }, (_req, body, done) => done(null, body));

    // per-IP gateway limiter (optional)
    scope.addHook('onRequest', async (req, reply) => {
      const limit = settings.general.gatewayRateLimitPerMinPerIp;
      if (limit > 0 && !ctx.ipLimiter.tryHit(`g:${req.ip}`, limit)) {
        reply.header('retry-after', '60');
        return sendError(reply, 429, 'Too many requests from this IP address.', 'ip_rate_limited');
      }
    });

    // Repeated invalid/missing API keys from one IP are throttled (key-guessing / misconfigured client loops).
    const AUTH_FAIL_LIMIT = 60;
    const authenticate = (req: FastifyRequest, model: string | null): { ok: true; key: ApiKey | null } | { ok: false; status: number; code: string; message: string; retryAfter?: number } => {
      const secret = bearer(req);
      if (!settings.general.requireApiKey && !secret) return { ok: true, key: null };
      const failKey = `gf:${req.ip}`;
      if (ctx.ipLimiter.count(failKey) >= AUTH_FAIL_LIMIT) {
        return { ok: false, status: 429, code: 'too_many_auth_failures', message: 'Too many requests with an invalid API key from this IP address. Try again in a minute.', retryAfter: 60 };
      }
      const r = apiKeys.check(secret, model);
      if (!r.ok) {
        if (r.status === 401) ctx.ipLimiter.hit(failKey);
        return r;
      }
      return { ok: true, key: r.key };
    };

    // ---------- models ----------
    const modelList = (key: ApiKey | null) => {
      const snap = store.snapshot();
      const seen = new Set<string>();
      const data: any[] = [];
      const push = (id: string, owned: string, created: number, extra: Record<string, unknown> = {}) => {
        if (seen.has(id)) return;
        if (key && !modelAllowed(key.allowedModels, id)) return;
        seen.add(id);
        data.push({ id, object: 'model', created: Math.floor(created / 1000), owned_by: owned, ...extra });
      };
      for (const c of snap.combos) if (c.enabled) push(c.name, 'arshiarouter-combo', c.createdAt, { combo: true, models: c.models });
      for (const a of snap.aliases) if (a.enabled) push(a.name, 'arshiarouter', a.createdAt, { alias: true });
      for (const m of snap.models) {
        const p = snap.providerById.get(m.providerId);
        if (!p || !p.enabled || !m.enabled) continue;
        const meta = modelMeta(m);
        const slug = providerSlug(p);
        // a whitespace-free ASCII id first: Hermes rejects ids with spaces, CLIs mangle non-ASCII names
        if (slug !== p.name) push(`${slug}/${m.upstreamId}`, slug, m.createdAt, meta);
        push(`${p.name}/${m.upstreamId}`, p.name, m.createdAt, meta);
        push(m.upstreamId, p.name, m.createdAt, meta);
        if (m.displayName) push(m.displayName, p.name, m.createdAt, meta);
      }
      return data;
    };

    for (const prefix of GATEWAY_PREFIXES) {
      scope.get(`${prefix}/models`, async (req, reply) => {
        const auth = authenticate(req, null);
        if (!auth.ok) return sendError(reply, auth.status, auth.message, auth.code, auth.retryAfter ? { 'retry-after': String(auth.retryAfter) } : {});
        // the catalog changes whenever a provider/model is added: never let a client or proxy cache it
        reply.header('cache-control', 'no-store');
        return { object: 'list', data: modelList(auth.key) };
      });

      scope.get(`${prefix}/models/*`, async (req, reply) => {
        const id = String((req.params as any)['*'] ?? ''); // already URL-decoded by the router
        const auth = authenticate(req, id);
        if (!auth.ok) return sendError(reply, auth.status, auth.message, auth.code);
        reply.header('cache-control', 'no-store');
        const m = modelList(auth.key).find((x) => x.id === id);
        if (!m) return sendError(reply, 404, `The model '${id}' does not exist`, 'model_not_found');
        return m;
      });
    }

    const health = async () => {
      const snap = store.snapshot();
      const enabled = snap.providers.filter((p) => p.enabled);
      let healthy = 0;
      for (const p of enabled) {
        const keys = snap.keys.filter((k) => k.providerId === p.id && k.enabled);
        const ids = keys.length ? keys.map((k) => `k${k.id}`) : [`p${p.id}`];
        if (ids.some((id) => engine.circuits.state(id) !== 'open')) healthy++;
      }
      const status = enabled.length === 0 ? 'no_providers' : healthy === enabled.length ? 'ok' : healthy > 0 ? 'degraded' : 'down';
      return { status, providers: { total: enabled.length, healthy }, uptime_s: Math.round(process.uptime()), version: ctx.config.version };
    };
    scope.get('/v1/health', health);
    scope.get('/health', health);

    // ---------- inference endpoints ----------
    for (const prefix of GATEWAY_PREFIXES) {
      for (const r of ROUTES) scope.post(`${prefix}${r.path}`, async (req, reply) => handle(r.endpoint, req, reply));
    }

    async function handle(endpoint: Endpoint, req: FastifyRequest, reply: FastifyReply) {
      const started = Date.now();
      let greq: GatewayRequest;
      if (Buffer.isBuffer(req.body)) {
        const ct = String(req.headers['content-type'] ?? '');
        const model = readMultipartField(req.body, ct, 'model');
        if (!model) return sendError(reply, 400, "Missing required field 'model'.", 'missing_model');
        greq = { endpoint, model, stream: false, raw: { buffer: req.body, contentType: ct } };
      } else {
        const body = req.body as Record<string, any> | undefined;
        if (!body || typeof body !== 'object' || Array.isArray(body)) return sendError(reply, 400, 'Request body must be a JSON object.', 'invalid_body');
        const def = settings.router.defaultModel;
        if (def && (body.model == null || body.model === '' || body.model === 'default' || body.model === 'auto')) body.model = def;
        if (typeof body.model !== 'string' || !body.model.trim() || body.model.length > 512) return sendError(reply, 400, "Missing or invalid field 'model'.", 'missing_model');
        if (body.stream === true && !settings.router.streamingEnabled) return sendError(reply, 400, 'Streaming is disabled on this router.', 'streaming_disabled');
        if (endpoint === 'chat' && (!Array.isArray(body.messages) || body.messages.length === 0)) {
          return sendError(reply, 400, "'messages' must be a non-empty array.", 'invalid_messages');
        }
        greq = { endpoint, model: body.model.trim(), stream: body.stream === true, json: body };
      }

      const baseLog = {
        endpoint,
        requestedModel: greq.model,
        stream: greq.stream,
        clientIp: req.ip
      };

      const auth = authenticate(req, greq.model);
      if (!auth.ok) {
        logs.request({
          ts: started, apiKeyId: null, ...baseLog, resolvedModel: null, providerId: null, providerKeyId: null, statusCode: auth.status, success: false,
          promptTokens: 0, completionTokens: 0, tokensEstimated: false, latencyMs: Date.now() - started, ttfbMs: null, retries: 0, fallbacks: 0, cost: 0, error: auth.code
        });
        return sendError(reply, auth.status, auth.message, auth.code, auth.retryAfter ? { 'retry-after': String(auth.retryAfter) } : {});
      }
      const apiKeyId = auth.key?.id ?? null;

      const controller = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableFinished) controller.abort();
      };
      reply.raw.on('close', onClose);

      const complete = (meta: ExecMeta) => {
        if (meta.comboId) comboRuns.record(meta, { ts: started, source: 'api', apiKeyId, stream: greq.stream, latencyMs: Date.now() - started });
        const tokens = (meta.usage?.promptTokens ?? 0) + (meta.usage?.completionTokens ?? 0);
        if (apiKeyId) apiKeys.addUsage(apiKeyId, tokens);
        logs.request({
          ts: started,
          apiKeyId,
          ...baseLog,
          resolvedModel: meta.resolvedModel,
          providerId: meta.providerId,
          providerKeyId: meta.providerKeyId,
          statusCode: meta.statusCode,
          success: meta.success,
          promptTokens: meta.usage?.promptTokens ?? 0,
          completionTokens: meta.usage?.completionTokens ?? 0,
          tokensEstimated: meta.tokensEstimated,
          latencyMs: Date.now() - started,
          ttfbMs: meta.ttfbMs,
          retries: meta.retries,
          fallbacks: meta.fallbacks,
          cost: meta.cost,
          error: meta.error,
          comboId: meta.comboId
        });
      };

      let result: ExecResult;
      try {
        result = await engine.execute(greq, { signal: controller.signal, onComplete: complete });
      } catch (e) {
        reply.raw.off('close', onClose);
        logs.event('error', 'gateway', `Unhandled router error: ${(e as Error).message}`);
        complete({
          providerId: null, providerName: null, providerKeyId: null, resolvedModel: null, attempts: 0, retries: 0, fallbacks: 0, usage: null,
          tokensEstimated: false, ttfbMs: null, cost: 0, error: `internal: ${(e as Error).message}`, statusCode: 500, success: false, trail: [], comboId: null, comboName: null
        });
        return sendError(reply, 500, 'Internal router error.', 'internal_error');
      }

      if (result.kind !== 'stream') reply.raw.off('close', onClose);
      for (const [k, v] of Object.entries(result.headers)) reply.header(k, v);

      if (result.kind === 'error') {
        if (controller.signal.aborted) return reply;
        return reply.code(result.status).send(result.body);
      }
      if (result.kind === 'json') return reply.code(200).send(result.body);
      if (result.kind === 'binary') return reply.code(200).type(result.contentType).send(result.body);

      // stream: write directly to the socket without buffering
      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        ...result.headers,
        'content-type': result.contentType,
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      });
      raw.flushHeaders?.();
      try {
        for await (const chunk of result.stream) {
          if (controller.signal.aborted || raw.destroyed) break;
          if (!raw.write(chunk)) {
            await Promise.race([once(raw, 'drain'), once(raw, 'close')]);
          }
        }
      } catch (e) {
        logs.event('warn', 'gateway', `Stream write failed: ${(e as Error).message}`);
      } finally {
        reply.raw.off('close', onClose);
        if (!raw.destroyed) raw.end();
      }
    }
  });
}
