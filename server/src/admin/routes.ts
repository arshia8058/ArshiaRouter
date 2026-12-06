import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError, idParam, parseBody, patchOf, requireSession } from './common.js';
import { getAdapter, listAdapters, PRESETS } from '../adapters/registry.js';
import { isSecretHeader, maskValue, MASK_PREFIX, validatePath } from '../adapters/common.js';
import { validateCustomConfig, PLACEHOLDERS, DEFAULT_TEMPLATE } from '../adapters/customHttp.js';
import type { Model, ProviderOptions } from '../types.js';
import { validateBaseUrl, SsrfError } from '../security/ssrf.js';
import { routerSettingsSchema, generalSettingsSchema, STRATEGIES } from '../services/settings.js';
import { AnalyticsService, rangeFromPreset } from '../services/analytics.js';
import { exportBackup, previewRestore, applyRestore } from '../services/backup.js';
import { circuitIdFor, healthIdFor } from '../router/planner.js';
import type { Provider, ProviderKey } from '../types.js';
import { COMBO_FAILOVER } from '../types.js';
import { sanitizeError } from '../services/modeltest.js';
import { diagnoseFailure, FAILURE_HINTS } from '../router/errors.js';
import type { GatewayRequest } from '../adapters/types.js';
import { schemaVersion } from '../db/database.js';
import { readText } from '../services/http.js';

// Any name (Persian, spaces, symbols…). Only `/` is reserved because public model ids are `provider/model`.
const providerName = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((n) => !n.includes('/'), 'نام نباید شامل / باشد (شناسهٔ مدل‌ها به شکل provider/model است)')
  .refine((n) => !/[\u0000-\u001f\u007f]/.test(n), 'نام شامل کاراکتر کنترلی است');
const headerRecord = z
  .record(z.string(), z.string().max(4000))
  .refine((h) => Object.keys(h).length <= 30, 'حداکثر ۳۰ هدر')
  .refine((h) => Object.keys(h).every((k) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(k)), 'نام هدر نامعتبر است');

const providerSchema = z.object({
  name: providerName,
  adapter: z.string().min(1).max(40),
  baseUrl: z.string().trim().min(1).max(2000),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(100000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  rpmLimit: z.number().int().min(0).max(1_000_000).optional(),
  timeoutMs: z.number().int().min(0).max(900_000).optional(),
  headers: headerRecord.optional(),
  options: z.lazy(() => optionsSchema).optional(),
  apiKey: z.string().trim().max(4000).optional(),
  keyLabel: z.string().trim().max(120).optional()
});

const pathStr = z.string().trim().max(300).optional();
const jsonPath = z.string().trim().max(300).optional();
const customHttpSchema = z.object({
  requestTemplate: z.string().max(20_000),
  response: z.object({
    content: z.string().trim().max(300),
    finishReason: jsonPath,
    promptTokens: jsonPath,
    completionTokens: jsonPath,
    model: jsonPath,
    error: jsonPath
  }),
  models: z.object({ listPath: jsonPath, idField: jsonPath }).optional(),
  stream: z
    .object({
      mode: z.enum(['none', 'sse', 'ndjson']),
      deltaPath: jsonPath,
      finishReasonPath: jsonPath,
      promptTokensPath: jsonPath,
      completionTokensPath: jsonPath,
      doneValue: z.string().max(100).optional()
    })
    .optional()
});
const optionsSchema = z.object({
  streamUsage: z.boolean().optional(),
  anthropicVersion: z.string().max(40).optional(),
  note: z.string().max(500).optional(),
  authStyle: z.enum(['bearer', 'header', 'query', 'none']).optional(),
  authHeaderName: z.string().trim().max(100).regex(/^[A-Za-z0-9-]*$/, 'نام هدر احراز هویت نامعتبر است').optional(),
  authPrefix: z.string().max(40).optional(),
  authQueryParam: z.string().trim().max(100).regex(/^[A-Za-z0-9_.-]*$/, 'نام پارامتر نامعتبر است').optional(),
  paths: z.object({ chat: pathStr, models: pathStr, embeddings: pathStr, responses: pathStr }).optional(),
  dropParams: z.array(z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_.-]+$/, 'نام پارامتر نامعتبر است')).max(50).optional(),
  paramOverrides: z
    .record(z.string(), z.any())
    .refine((o) => JSON.stringify(o).length <= 20_000, 'پارامترهای اجباری بیش از حد بزرگ است')
    .optional(),
  forwardOpenRouterFields: z.boolean().optional(),
  retry: z.object({ attempts: z.number().int().min(0).max(5).optional(), backoffMs: z.number().int().min(0).max(30_000).optional() }).optional(),
  extraBody: z
    .record(z.string(), z.any())
    .refine((o) => JSON.stringify(o).length <= 20_000, 'پارامترهای اضافه بیش از حد بزرگ است')
    .optional(),
  defaultModel: z.string().trim().max(300).optional(),
  custom: customHttpSchema.optional()
});

const keySchema = z.object({
  label: z.string().trim().min(1).max(120),
  key: z.string().trim().min(1).max(4000).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(100000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  rpmLimit: z.number().int().min(0).max(1_000_000).optional()
});

const capsSchema = z
  .object({
    streaming: z.boolean().optional(),
    tools: z.boolean().optional(),
    vision: z.boolean().optional(),
    json: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    embeddings: z.boolean().optional(),
    images: z.boolean().optional(),
    audio: z.boolean().optional()
  })
  .strict();

const modelSchema = z.object({
  providerId: z.number().int().positive(),
  upstreamId: z.string().trim().min(1).max(300),
  displayName: z.string().trim().max(200).nullable().optional(),
  category: z.enum(['chat', 'embedding', 'image', 'audio', 'other']).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(100000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  caps: capsSchema.optional(),
  priceInput: z.number().min(0).max(100000).nullable().optional(),
  priceOutput: z.number().min(0).max(100000).nullable().optional(),
  contextLength: z.number().int().min(0).max(100_000_000).nullable().optional(),
  fallbackModel: z.string().trim().max(300).nullable().optional()
});

const aliasSchema = z.object({
  name: z.string().trim().min(1).max(200).regex(/^[^\s]+$/, 'نام نباید فاصله داشته باشد'),
  targets: z.array(z.string().trim().min(1).max(300)).min(1).max(30),
  strategy: z.enum(STRATEGIES).nullable().optional(),
  enabled: z.boolean().optional(),
  description: z.string().trim().max(500).nullable().optional()
});

const comboSchema = z.object({
  name: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:\-]*$/, 'فقط حروف انگلیسی، عدد و . _ - : (بدون فاصله و /)'),
  description: z.string().trim().max(500).nullable().optional(),
  enabled: z.boolean().optional(),
  models: z.array(z.string().trim().min(1).max(300)).min(1, 'حداقل یک مدل لازم است').max(20),
  retries: z.number().int().min(0).max(5).nullable().optional(),
  timeoutMs: z.number().int().min(0).max(900_000).optional(),
  failover: z.enum(COMBO_FAILOVER).optional()
});

const apiKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresAt: z.number().int().positive().nullable().optional(),
  rpmLimit: z.number().int().min(0).max(1_000_000).optional(),
  dailyRequestLimit: z.number().int().min(0).max(100_000_000).optional(),
  tokenLimit: z.number().int().min(0).max(1e13).optional(),
  allowedModels: z.array(z.string().trim().min(1).max(512)).max(500).optional()
});

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { store, settings, engine, healthChecker, logs, apiKeys, modelSync } = ctx;
  const analytics = new AnalyticsService(ctx.db);

  const checkUrl = (url: string) => {
    try {
      return validateBaseUrl(url, settings.general.allowPrivateProviderUrls).toString().replace(/\/+$/, '');
    } catch (e) {
      if (e instanceof SsrfError) throw new HttpError(400, e.message);
      throw e;
    }
  };

  /** Clean + validate provider options for the given protocol. Empty strings are dropped. */
  const checkOptions = (adapterId: string, raw: ProviderOptions | undefined): ProviderOptions => {
    const o: any = JSON.parse(JSON.stringify(raw ?? {}));
    for (const k of ['authHeaderName', 'authPrefix', 'authQueryParam', 'defaultModel', 'note', 'anthropicVersion']) if (o[k] === '') delete o[k];
    if (o.paths) {
      for (const k of Object.keys(o.paths)) {
        if (!o.paths[k]) delete o.paths[k];
        else {
          const e = validatePath(o.paths[k]);
          if (e) throw new HttpError(400, `مسیر ${k}: ${e}`);
        }
      }
      if (!Object.keys(o.paths).length) delete o.paths;
    }
    if (o.authStyle === 'header' && !o.authHeaderName) throw new HttpError(400, 'برای احراز هویت با هدر سفارشی، نام هدر را وارد کنید');
    if (o.authStyle === 'query' && !o.authQueryParam) throw new HttpError(400, 'برای احراز هویت با Query، نام پارامتر را وارد کنید');
    if (o.extraBody && !Object.keys(o.extraBody).length) delete o.extraBody;
    if (adapterId === 'custom-http') {
      const errs = validateCustomConfig(o.custom);
      if (errs.length) throw new HttpError(400, `تنظیمات Custom HTTP نامعتبر است: ${errs.join(' | ')}`);
    } else delete o.custom;
    return o;
  };

  /** Header values are encrypted at rest; values that look secret are masked before leaving the backend. */
  const headerView = (h: Record<string, string>) =>
    Object.entries(h).map(([name, value]) => (isSecretHeader(name, value) ? { name, value: maskValue(value), secret: true } : { name, value, secret: false }));

  /** Merge submitted headers with stored ones: an empty or masked value keeps the stored secret. */
  const mergeHeaders = (incoming: Record<string, string>, cur: Record<string, string>) => {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries(incoming)) merged[k] = (v === '' || v.startsWith(MASK_PREFIX)) && cur[k] !== undefined ? cur[k] : v;
    for (const [k, v] of Object.entries(merged)) if (v.startsWith(MASK_PREFIX)) throw new HttpError(400, `مقدار هدر ${k} را وارد کنید`);
    return merged;
  };

  const keyView = (k: ProviderKey, p: Provider) => {
    const cid = circuitIdFor(p, k);
    const cd = engine.cooldowns.get(healthIdFor(p, k));
    const h = engine.health.get(k.id);
    return {
      id: k.id,
      providerId: k.providerId,
      label: k.label,
      keyHint: k.keyHint,
      enabled: k.enabled,
      priority: k.priority,
      weight: k.weight,
      rpmLimit: k.rpmLimit,
      lastError: k.lastError,
      lastErrorAt: k.lastErrorAt,
      lastUsedAt: k.lastUsedAt,
      successCount: k.successCount,
      failureCount: k.failureCount,
      createdAt: k.createdAt,
      circuit: engine.circuits.snapshot(cid),
      cooldownUntil: cd && cd > Date.now() ? cd : null,
      latencyMs: h.latencyEwma != null ? Math.round(h.latencyEwma) : null,
      lastProbe: healthChecker.lastProbe.get(cid) ?? null,
      rpmUsed: Math.round(engine.limiter.count(`k${k.id}`))
    };
  };

  const providerStatus = (p: Provider, keys: ReturnType<typeof keyView>[]) => {
    if (!p.enabled) return 'disabled';
    const adapter = getAdapter(p.adapter);
    if (!keys.length) {
      if (adapter?.requiresKey) return 'no_keys';
      const s = engine.circuits.state(circuitIdFor(p, null));
      const probe = healthChecker.lastProbe.get(circuitIdFor(p, null));
      if (s === 'open') return 'down';
      if (probe && !probe.ok) return 'degraded';
      return s === 'half_open' ? 'degraded' : 'healthy';
    }
    const active = keys.filter((k) => k.enabled);
    if (!active.length) return 'no_keys';
    const usable = active.filter((k) => k.circuit.state !== 'open' && !k.cooldownUntil);
    if (!usable.length) return 'down';
    if (usable.length < active.length || usable.some((k) => k.circuit.state === 'half_open')) return 'degraded';
    return 'healthy';
  };

  const originOf = (u: string) => {
    try {
      return new URL(u).origin;
    } catch {
      return u;
    }
  };

  const lastTestOf = (id: number) => {
    try {
      const raw = settings.getState(`provider-test:${id}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const providerView = (p: Provider) => {
    const keys = store.listKeys(p.id).map((k) => keyView(k, p));
    const modelCount = (ctx.db.prepare('SELECT COUNT(*) c FROM models WHERE provider_id = ?').get(p.id) as { c: number }).c;
    const keyless = keys.length === 0 ? healthChecker.lastProbe.get(circuitIdFor(p, null)) ?? null : null;
    return {
      id: p.id,
      name: p.name,
      adapter: p.adapter,
      baseUrl: p.baseUrl,
      enabled: p.enabled,
      priority: p.priority,
      weight: p.weight,
      rpmLimit: p.rpmLimit,
      timeoutMs: p.timeoutMs,
      headerNames: Object.keys(p.headers),
      headers: headerView(p.headers),
      options: p.options,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      keys,
      modelCount,
      status: providerStatus(p, keys),
      keylessCircuit: keys.length === 0 ? engine.circuits.snapshot(circuitIdFor(p, null)) : null,
      lastProbe: keyless,
      lastTest: lastTestOf(p.id),
      modelSync: modelSync.status(p.id),
      canListModels: modelSync.canList(p.id),
      rpmUsed: Math.round(engine.limiter.count(`p${p.id}`))
    };
  };

  app.register(async (scope) => {
    scope.addHook('preHandler', requireSession(ctx));
    scope.addHook('onSend', async (_req, reply, payload) => {
      reply.header('cache-control', 'no-store');
      return payload;
    });

    // ---------- meta ----------
    scope.get('/api/admin/adapters', async () => ({
      adapters: listAdapters().map((a) => ({ id: a.id, label: a.label, description: a.description, defaultBaseUrl: a.defaultBaseUrl ?? null, requiresKey: a.requiresKey, supports: a.supports })),
      presets: PRESETS,
      customHttp: { placeholders: PLACEHOLDERS, defaultTemplate: DEFAULT_TEMPLATE }
    }));

    scope.get('/api/admin/overview', async () => {
      const r = rangeFromPreset('24h');
      const providers = store.listProviders().map(providerView);
      const models = store.listModels();
      const totals = analytics.totals(r);
      const allTime = analytics.totals({ from: 0, to: Date.now() + 1 });
      const healthy = providers.filter((p) => p.status === 'healthy').length;
      const enabled = providers.filter((p) => p.enabled).length;
      const routerStatus = enabled === 0 ? 'no_providers' : healthy === enabled ? 'healthy' : providers.some((p) => p.enabled && (p.status === 'healthy' || p.status === 'degraded')) ? 'degraded' : 'down';
      return {
        routerStatus,
        totals24h: totals,
        totalsAll: allTime,
        providers: { total: providers.length, enabled, healthy, list: providers.map((p) => ({ id: p.id, name: p.name, status: p.status, keys: p.keys.length, models: p.modelCount })) },
        models: {
          total: models.length,
          enabled: models.filter((m) => m.enabled).length,
          aliases: store.listAliases().length,
          combos: store.listCombos().length,
          tested: models.filter((m) => m.testStatus).length,
          testOk: models.filter((m) => m.testStatus === 'ok').length
        },
        apiKeys: { total: store.listApiKeys().length, active: store.listApiKeys().filter((k) => k.status === 'active').length },
        series: analytics.timeseries(r, r.bucketMs),
        topModels: analytics.byModel(r, 5),
        recentErrors: analytics.recentErrors(6),
        inflight: engine.inflightCount,
        uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
        update: ctx.updates.summary()
      };
    });

    // ---------- providers ----------
    scope.get('/api/admin/providers', async () => store.listProviders().map(providerView));

    scope.get('/api/admin/providers/:id', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      return providerView(p);
    });

    scope.post('/api/admin/providers', async (req) => {
      const body = parseBody(providerSchema, req.body);
      const adapter = getAdapter(body.adapter);
      if (!adapter) throw new HttpError(400, 'Adapter نامعتبر است');
      const baseUrl = checkUrl(body.baseUrl);
      if (store.getProviderByName(body.name)) throw new HttpError(409, 'Provider با این نام وجود دارد');
      if (body.headers) mergeHeaders(body.headers, {});
      const options = checkOptions(body.adapter, body.options);
      const p = store.createProvider({ ...body, baseUrl, options });
      if (body.apiKey) store.createKey(p.id, { label: body.keyLabel || 'کلید اصلی', key: body.apiKey });
      logs.event('info', 'admin', `Provider "${p.name}" created`);
      modelSync.auto(p.id, 'create'); // background: the response does not wait for discovery
      return providerView(store.getProvider(p.id)!);
    });

    scope.put('/api/admin/providers/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(providerSchema.partial().omit({ apiKey: true, keyLabel: true }).extend({ confirmKeyTransfer: z.boolean().optional() }), req.body);
      const cur = store.getProvider(id);
      if (!cur) throw new HttpError(404, 'Provider یافت نشد');
      if (body.adapter && !getAdapter(body.adapter)) throw new HttpError(400, 'Adapter نامعتبر است');
      if (body.name && body.name !== cur.name && store.getProviderByName(body.name)) throw new HttpError(409, 'Provider با این نام وجود دارد');
      const patch: any = { ...body };
      delete patch.confirmKeyTransfer;
      if (body.baseUrl) patch.baseUrl = checkUrl(body.baseUrl);
      // Moving a provider's stored API keys / secret headers to a different host must be explicit:
      // otherwise a hijacked admin session could re-point a provider and harvest its key.
      if (patch.baseUrl && originOf(patch.baseUrl) !== originOf(cur.baseUrl) && !body.confirmKeyTransfer) {
        const hasSecrets = store.listKeys(cur.id).length > 0 || Object.entries(cur.headers).some(([k, v]) => isSecretHeader(k, v));
        if (hasSecrets) throw Object.assign(new HttpError(409, `آدرس به میزبان دیگری (${originOf(patch.baseUrl)}) تغییر کرده است؛ کلیدهای ذخیره‌شده به آن ارسال خواهند شد. برای ادامه تأیید کنید.`), { code: 'confirm_key_transfer' });
      }
      // headers: keep existing values for header names sent with empty value
      if (body.headers) patch.headers = mergeHeaders(body.headers, cur.headers);
      if (body.options !== undefined || body.adapter) patch.options = checkOptions(body.adapter ?? cur.adapter, body.options ?? cur.options);
      const p = store.updateProvider(id, patch)!;
      logs.event('info', 'admin', `Provider "${p.name}" updated`);
      // where the models come from changed (or the provider came back): rediscover in the background
      const moved =
        (patch.baseUrl && patch.baseUrl !== cur.baseUrl) ||
        (patch.adapter && patch.adapter !== cur.adapter) ||
        (patch.options && JSON.stringify(patch.options) !== JSON.stringify(cur.options)) ||
        (patch.headers && JSON.stringify(patch.headers) !== JSON.stringify(cur.headers));
      if (moved) modelSync.auto(p.id, 'update');
      else if (body.enabled === true && !cur.enabled) modelSync.auto(p.id, 'enable');
      return providerView(p);
    });

    scope.delete('/api/admin/providers/:id', async (req) => {
      const id = idParam(req);
      const p = store.getProvider(id);
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      for (const k of store.listKeys(id)) {
        engine.circuits.forget(`k${k.id}`);
        engine.health.forget(k.id);
      }
      store.deleteProvider(id);
      logs.event('info', 'admin', `Provider "${p.name}" deleted`);
      return { ok: true };
    });

    scope.post('/api/admin/providers/test-draft', async (req) => {
      const body = parseBody(
        z.object({
          adapter: z.string(),
          baseUrl: z.string().max(2000),
          apiKey: z.string().max(4000).optional(),
          headers: headerRecord.optional(),
          options: optionsSchema.optional(),
          /** When editing an existing provider: reuse its stored key / secret headers for masked values. */
          providerId: z.number().int().positive().optional()
        }),
        req.body
      );
      if (!getAdapter(body.adapter)) throw new HttpError(400, 'Adapter نامعتبر است');
      const baseUrl = checkUrl(body.baseUrl);
      const stored = body.providerId ? store.getProvider(body.providerId) : undefined;
      // stored secrets are only reused against the provider's own origin (no key exfiltration via a draft URL)
      const existing = stored && originOf(stored.baseUrl) === originOf(baseUrl) ? stored : undefined;
      let apiKey = body.apiKey ?? '';
      if (!apiKey && existing) {
        const k = store.listKeys(existing.id).find((x) => x.enabled);
        if (k) apiKey = store.decryptKey(k);
      }
      const draft: Provider = {
        id: 0, name: 'draft', adapter: body.adapter, baseUrl, enabled: true, priority: 0, weight: 1, rpmLimit: 0, timeoutMs: 0,
        headers: mergeHeaders(body.headers ?? {}, existing?.headers ?? {}), options: checkOptions(body.adapter, body.options), createdAt: 0, updatedAt: 0
      };
      const r = await healthChecker.probe(draft, null, apiKey);
      return { ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error, category: r.category ?? null, hint: r.hint ?? null, modelCount: r.models.length, models: r.models.slice(0, 50).map((m) => m.id) };
    });

    // Optional helper: guess the protocol from how the server answers (never from the name).
    // Each candidate gets a real GET of its model-list endpoint with its native auth.
    scope.post('/api/admin/providers/detect', async (req) => {
      const body = parseBody(z.object({ baseUrl: z.string().max(2000), apiKey: z.string().max(4000).optional(), providerId: z.number().int().positive().optional() }), req.body);
      const baseUrl = checkUrl(body.baseUrl);
      const stored = body.providerId ? store.getProvider(body.providerId) : undefined;
      let apiKey = body.apiKey ?? '';
      if (!apiKey && stored && originOf(stored.baseUrl) === originOf(baseUrl)) {
        const k = store.listKeys(stored.id).find((x) => x.enabled);
        if (k) apiKey = store.decryptKey(k);
      }
      const candidates: Array<{ adapter: string; baseUrl: string }> = [];
      const trimmed = baseUrl.replace(/\/+$/, '');
      const add = (adapter: string, u: string) => {
        if (!candidates.some((c) => c.adapter === adapter && c.baseUrl === u)) candidates.push({ adapter, baseUrl: u });
      };
      for (const a of ['openai-compatible', 'anthropic', 'gemini']) {
        add(a, trimmed);
        if (a === 'gemini' && !/\/v1(beta|alpha)?$/.test(trimmed)) add(a, `${trimmed}/v1beta`);
        if (a !== 'gemini' && !/\/v\d+$/.test(trimmed)) add(a, `${trimmed}/v1`);
      }
      // Evidence is the protocol's own response shape, not just "some list parsed":
      //   Gemini   → { models: [{ name: "models/…" }] }
      //   Anthropic→ { data: [{ type: "model", id }] } (answers x-api-key + anthropic-version)
      //   OpenAI   → { data: [{ id, object: "model" }] } (answers Authorization: Bearer)
      const shapeOk = (adapter: string, j: any): boolean => {
        if (adapter === 'gemini') return Array.isArray(j?.models) && j.models.some((m: any) => typeof m?.name === 'string' && m.name.startsWith('models/'));
        if (adapter === 'anthropic') return Array.isArray(j?.data) && j.data.some((m: any) => m?.type === 'model' && typeof m?.id === 'string');
        return Array.isArray(j?.data) && j.data.some((m: any) => typeof m?.id === 'string') && !j.data.every((m: any) => m?.type === 'model' && !m?.object);
      };
      const results = [];
      for (const c of candidates) {
        const draft: Provider = { id: 0, name: 'detect', adapter: c.adapter, baseUrl: c.baseUrl, enabled: true, priority: 0, weight: 1, rpmLimit: 0, timeoutMs: 15_000, headers: {}, options: {}, createdAt: 0, updatedAt: 0 };
        const adapter = getAdapter(c.adapter)!;
        const t0 = Date.now();
        try {
          const res = await ctx.http.send(adapter.buildListModels(draft, apiKey), { headersTimeoutMs: 15_000, bodyTimeoutMs: 15_000 });
          const text = await readText(res.body, 4 * 1024 * 1024);
          let j: any = null;
          try {
            j = JSON.parse(text);
          } catch {
            /* not json */
          }
          const ok = res.status >= 200 && res.status < 300 && shapeOk(c.adapter, j);
          const category = ok ? null : diagnoseFailure({ status: res.status, message: text.slice(0, 300), stage: 'models', contentType: String(res.headers['content-type'] ?? '') });
          const models = ok ? adapter.parseListModels(j, draft) : [];
          results.push({ adapter: c.adapter, baseUrl: c.baseUrl, ok, status: res.status, latencyMs: Date.now() - t0, modelCount: models.length, category, sample: models.slice(0, 5).map((m) => m.id) });
        } catch (e) {
          const msg = (e as Error).message;
          results.push({ adapter: c.adapter, baseUrl: c.baseUrl, ok: false, status: null, latencyMs: Date.now() - t0, modelCount: 0, category: diagnoseFailure({ status: null, message: `${(e as any).code ?? ''} ${msg}`, stage: 'models' }), sample: [] });
        }
      }
      const order = ['gemini', 'anthropic', 'openai-compatible'];
      const suggestion = results.filter((r) => r.ok).sort((a, b) => order.indexOf(a.adapter) - order.indexOf(b.adapter))[0] ?? null;
      return { suggestion: suggestion ? { adapter: suggestion.adapter, baseUrl: suggestion.baseUrl } : null, results };
    });

    scope.post('/api/admin/providers/:id/test', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const body = parseBody(z.object({ keyId: z.number().int().positive().optional() }), req.body);
      const keys = store.listKeys(p.id).filter((k) => (body.keyId ? k.id === body.keyId : true));
      const pool: Array<ProviderKey | null> = keys.length ? keys : [null];
      const results = [];
      for (const k of pool) {
        const r = await healthChecker.probe(p, k);
        const cid = circuitIdFor(p, k);
        healthChecker.lastProbe.set(cid, r);
        if (r.ok && engine.circuits.state(cid) !== 'closed') engine.circuits.reset(cid);
        if (!r.ok && k) store.recordKeyOutcome(k.id, false, `test: ${r.error}`);
        results.push({ keyId: k?.id ?? null, label: k?.label ?? null, ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error, category: r.category ?? null, hint: r.hint ?? null, modelCount: r.models.length });
      }
      logs.event(results.every((r) => r.ok) ? 'info' : 'warn', 'admin', `Connection test for "${p.name}": ${results.filter((r) => r.ok).length}/${results.length} OK`);
      return { ok: results.some((r) => r.ok), results };
    });

    scope.post('/api/admin/providers/:id/sync-models', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const opts = parseBody(z.object({ pruneMissing: z.boolean().optional() }).default({}), req.body ?? {});
      try {
        // joins an automatic sync that is already running for this provider (no double discovery)
        return await modelSync.sync(p.id, { pruneMissing: opts.pruneMissing });
      } catch (e) {
        throw new HttpError(502, (e as Error).message);
      }
    });

    // Real test message through a provider (default model, a registered model or any upstream id).
    scope.post('/api/admin/providers/:id/test-message', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const body = parseBody(
        z.object({
          model: z.string().trim().max(300).optional(),
          prompt: z.string().max(2000).optional(),
          mode: z.enum(['chat', 'stream', 'tools']).optional(),
          maxTokens: z.number().int().min(1).max(4096).optional()
        }).default({}),
        req.body ?? {}
      );
      const upstreamId = body.model || p.options?.defaultModel || store.listModels().find((m) => m.providerId === p.id && m.enabled)?.upstreamId;
      if (!upstreamId) throw new HttpError(400, 'مدلی مشخص نشده است (مدل پیش‌فرض یا مدل دستی تعریف کنید)');
      const registered = store.listModels().find((m) => m.providerId === p.id && m.upstreamId === upstreamId);
      const model: Model = registered ?? {
        id: 0, providerId: p.id, upstreamId, displayName: null, category: 'chat', enabled: true, priority: 100, weight: 1, caps: {},
        priceInput: null, priceOutput: null, contextLength: null, fallbackModel: null, source: 'manual', createdAt: 0, updatedAt: 0
      } as Model;
      return ctx.modelTests.testModel(model, { mode: body.mode ?? 'chat', prompt: body.prompt, maxTokens: body.maxTokens ?? 32 });
    });

    // Full diagnostic: connection + model list, real chat, real streaming, real tool-calling loop.
    // Every failure is classified (auth / base_url / protocol_mismatch / model_not_found / down …)
    // and the summary is persisted so the panel shows the last test status after a reload/restart.
    const diagnosing = new Set<number>();
    scope.post('/api/admin/providers/:id/diagnose', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const body = parseBody(
        z.object({
          model: z.string().trim().max(300).optional(),
          checks: z.array(z.enum(['connection', 'chat', 'stream', 'tools'])).min(1).max(4).optional(),
          keyId: z.number().int().positive().optional()
        }).default({}),
        req.body ?? {}
      );
      if (diagnosing.has(p.id)) throw new HttpError(409, 'تست این Provider در حال اجراست');
      diagnosing.add(p.id);
      try {
        const checks = body.checks ?? ['connection', 'chat', 'stream', 'tools'];
        const key = body.keyId ? store.listKeys(p.id).find((k) => k.id === body.keyId) ?? null : store.listKeys(p.id).filter((k) => k.enabled).sort((a, b) => a.priority - b.priority || a.id - b.id)[0] ?? null;
        const results: any[] = [];
        let models: string[] = [];
        if (checks.includes('connection')) {
          const r = await healthChecker.probe(p, key);
          healthChecker.lastProbe.set(circuitIdFor(p, key), r);
          models = r.models.map((m) => m.id);
          results.push({ check: 'connection', ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error, category: r.category ?? null, hint: r.hint ?? null, output: r.ok ? `${r.models.length} مدل` : null, models: models.slice(0, 20) });
        }
        const chatModels = store.listModels().filter((m) => m.providerId === p.id && m.enabled && (m.category === 'chat' || !m.category));
        const upstreamId = body.model || p.options?.defaultModel || chatModels[0]?.upstreamId || models[0];
        for (const mode of ['chat', 'stream', 'tools'] as const) {
          if (!checks.includes(mode)) continue;
          if (!upstreamId) {
            results.push({ check: mode, ok: false, skipped: true, status: null, latencyMs: 0, error: 'مدلی برای تست مشخص نیست (مدل پیش‌فرض یا مدل دستی تعریف کنید)', category: null, hint: null, output: null });
            continue;
          }
          const registered = store.listModels().find((m) => m.providerId === p.id && m.upstreamId === upstreamId);
          const model: Model = registered ?? ({
            id: 0, providerId: p.id, upstreamId, displayName: null, category: 'chat', enabled: true, priority: 100, weight: 1, caps: {},
            priceInput: null, priceOutput: null, contextLength: null, fallbackModel: null, source: 'manual', createdAt: 0, updatedAt: 0
          } as Model);
          const r = await ctx.modelTests.testModel(model, { mode, keyId: key?.id, maxTokens: mode === 'tools' ? 256 : 32 });
          const ok = r.success && r.valid;
          const category = ok ? null : diagnoseFailure({ status: r.httpStatus, message: r.error ?? '', stage: 'chat' });
          results.push({ check: mode, ok, status: r.httpStatus, latencyMs: r.latencyMs, ttfbMs: r.ttfbMs, error: r.error, category, hint: category ? FAILURE_HINTS[category] : null, output: r.output, model: upstreamId });
        }
        const summary = { at: Date.now(), model: upstreamId ?? null, keyId: key?.id ?? null, ok: results.every((x) => x.ok), results };
        settings.setState(`provider-test:${p.id}`, JSON.stringify(summary));
        logs.event(summary.ok ? 'info' : 'warn', 'admin', `Diagnostics for "${p.name}": ${results.filter((x) => x.ok).length}/${results.length} OK`);
        return summary;
      } finally {
        diagnosing.delete(p.id);
      }
    });

    scope.get('/api/admin/providers/:id/errors', async (req) => {
      const id = idParam(req);
      const rows = ctx.db
        .prepare('SELECT ts, requested_model AS model, status_code AS status, error FROM request_logs WHERE provider_id = ? AND success = 0 ORDER BY ts DESC LIMIT 20')
        .all(id);
      return { items: rows };
    });

    // ---------- provider keys ----------
    scope.post('/api/admin/providers/:id/keys', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const body = parseBody(keySchema.required({ key: true }), req.body);
      const k = store.createKey(p.id, body);
      logs.event('info', 'admin', `Key "${k.label}" added to "${p.name}"`);
      modelSync.auto(p.id, 'key');
      return keyView(k, p);
    });

    scope.put('/api/admin/keys/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(keySchema.partial(), req.body);
      const k = store.updateKey(id, body as any);
      if (!k) throw new HttpError(404, 'کلید یافت نشد');
      if (body.key) {
        engine.circuits.reset(`k${id}`);
        engine.cooldowns.delete(id);
      }
      return keyView(k, store.getProvider(k.providerId)!);
    });

    scope.post('/api/admin/keys/:id/reset', async (req) => {
      const id = idParam(req);
      const k = store.updateKey(id, { clearError: true } as any);
      if (!k) throw new HttpError(404, 'کلید یافت نشد');
      engine.circuits.reset(`k${id}`);
      engine.cooldowns.delete(id);
      logs.event('info', 'admin', `Key "${k.label}" health state reset`);
      return keyView(k, store.getProvider(k.providerId)!);
    });

    scope.delete('/api/admin/keys/:id', async (req) => {
      const id = idParam(req);
      if (!store.deleteKey(id)) throw new HttpError(404, 'کلید یافت نشد');
      engine.circuits.forget(`k${id}`);
      engine.health.forget(id);
      engine.cooldowns.delete(id);
      return { ok: true };
    });

    scope.post('/api/admin/providers/:id/reset-circuit', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      engine.circuits.reset(circuitIdFor(p, null));
      engine.cooldowns.delete(-p.id);
      for (const k of store.listKeys(p.id)) {
        engine.circuits.reset(`k${k.id}`);
        engine.cooldowns.delete(k.id);
      }
      return providerView(p);
    });

    // ---------- models ----------
    scope.get('/api/admin/models', async () => {
      const snap = store.snapshot();
      return store.listModels().map((m) => {
        const p = snap.providerById.get(m.providerId);
        return { ...m, providerName: p?.name ?? '—', providerEnabled: p?.enabled ?? false, publicName: p ? `${p.name}/${m.upstreamId}` : m.upstreamId };
      });
    });

    scope.post('/api/admin/models', async (req) => {
      const body = parseBody(modelSchema, req.body);
      if (!store.getProvider(body.providerId)) throw new HttpError(400, 'Provider نامعتبر است');
      const dup = ctx.db.prepare('SELECT id, source FROM models WHERE provider_id = ? AND upstream_id = ?').get(body.providerId, body.upstreamId) as { id: number; source: string } | undefined;
      // automatic discovery may already have added this id (e.g. right after the provider was created):
      // registering it by hand adopts that row with the given settings instead of failing
      if (dup && dup.source === 'auto') return store.adoptModel(dup.id, body);
      if (dup) throw new HttpError(409, 'این مدل برای این Provider قبلاً ثبت شده است');
      return store.createModel({ ...body, source: 'manual' });
    });

    scope.put('/api/admin/models/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(modelSchema.partial().omit({ providerId: true }), req.body);
      const cur = store.getModel(id);
      if (!cur) throw new HttpError(404, 'مدل یافت نشد');
      if (body.upstreamId && body.upstreamId !== cur.upstreamId) {
        const dup = ctx.db.prepare('SELECT id FROM models WHERE provider_id = ? AND upstream_id = ? AND id != ?').get(cur.providerId, body.upstreamId, id);
        if (dup) throw new HttpError(409, 'این شناسه برای این Provider وجود دارد');
      }
      return store.updateModel(id, body);
    });

    scope.delete('/api/admin/models/:id', async (req) => {
      if (!store.deleteModel(idParam(req))) throw new HttpError(404, 'مدل یافت نشد');
      return { ok: true };
    });

    scope.post('/api/admin/models/bulk', async (req) => {
      const body = parseBody(z.object({ ids: z.array(z.number().int().positive()).min(1).max(5000), action: z.enum(['enable', 'disable', 'delete']) }), req.body);
      let n = 0;
      ctx.db.transaction(() => {
        for (const id of body.ids) {
          if (body.action === 'delete') n += store.deleteModel(id) ? 1 : 0;
          else n += store.updateModel(id, { enabled: body.action === 'enable' }) ? 1 : 0;
        }
      })();
      return { ok: true, affected: n };
    });

    const testOpts = z.object({
      mode: z.enum(['chat', 'stream', 'embeddings', 'tools']).optional(),
      prompt: z.string().max(2000).optional(),
      maxTokens: z.number().int().min(1).max(4096).optional(),
      keyId: z.number().int().positive().optional()
    });

    // Real access test: a request is sent straight to the model's provider and the result is persisted.
    scope.post('/api/admin/models/:id/test', async (req) => {
      const m = store.getModel(idParam(req));
      if (!m) throw new HttpError(404, 'مدل یافت نشد');
      const body = parseBody(testOpts.default({}), req.body ?? {});
      return ctx.modelTests.testModel(m, body);
    });

    scope.post('/api/admin/model-tests/batch', async (req) => {
      const body = parseBody(
        testOpts
          .omit({ keyId: true })
          .extend({
            modelIds: z.array(z.number().int().positive()).max(200).optional(),
            providerId: z.number().int().positive().optional(),
            onlyEnabled: z.boolean().default(true),
            concurrency: z.number().int().min(1).max(8).default(3)
          }),
        req.body ?? {}
      );
      let models = store.listModels();
      if (body.modelIds?.length) {
        const ids = new Set(body.modelIds);
        models = models.filter((m) => ids.has(m.id));
      } else if (body.providerId) models = models.filter((m) => m.providerId === body.providerId);
      else if (!body.modelIds) throw new HttpError(400, 'مدل یا Provider را مشخص کنید');
      if (body.onlyEnabled) models = models.filter((m) => m.enabled);
      if (!models.length) throw new HttpError(400, 'هیچ مدلی برای تست پیدا نشد');
      if (models.length > 200) throw new HttpError(400, 'حداکثر ۲۰۰ مدل در هر تست گروهی');
      const { modelIds: _a, providerId: _b, onlyEnabled: _c, ...opts } = body;
      return ctx.modelTests.testMany(models, opts);
    });

    scope.get('/api/admin/model-tests', async (req) => {
      const q = parseBody(
        z.object({
          page: z.coerce.number().int().min(1).max(100000).default(1),
          pageSize: z.coerce.number().int().min(5).max(200).default(25),
          modelId: z.coerce.number().int().positive().optional(),
          providerId: z.coerce.number().int().positive().optional(),
          status: z.enum(['ok', 'failed', '']).optional(),
          batchId: z.string().max(40).optional(),
          search: z.string().max(200).optional()
        }),
        req.query
      );
      return ctx.modelTests.list({ ...q, status: q.status || undefined, search: q.search || undefined, batchId: q.batchId || undefined });
    });

    scope.delete('/api/admin/model-tests', async () => {
      const n = ctx.modelTests.clear();
      logs.event('warn', 'admin', `Model test history cleared (${n} rows)`);
      return { ok: true, deleted: n };
    });

    // ---------- combos ----------
    const comboView = (c: ReturnType<typeof store.listCombos>[number], stats = ctx.comboRuns.stats()) => {
      const snap = store.snapshot();
      const preview = engine.preview({ endpoint: 'chat', model: c.name, stream: false, json: { model: c.name, messages: [{ role: 'user', content: '' }] } });
      // per target: does it resolve, and how many usable candidates does it have right now
      const targets = c.models.map((t, i) => {
        const steps = preview.steps.filter((s) => s.comboIndex === i);
        return { target: t, resolved: steps.length > 0, candidates: steps.reduce((n, s) => n + s.candidates.length, 0) };
      });
      void snap;
      return { ...c, targets, stats: stats.get(c.id) ?? { runs: 0, ok: 0, avgLatencyMs: 0, lastTs: null, lastModel: null, lastSuccess: null } };
    };

    const checkComboName = (name: string, selfId?: number) => {
      if (store.listCombos().some((c) => c.name === name && c.id !== selfId)) throw new HttpError(409, 'Combo با این نام وجود دارد');
      if (store.listAliases().some((a) => a.name === name)) throw new HttpError(409, 'یک Alias با این نام وجود دارد');
      if (name.includes('/')) throw new HttpError(400, 'نام Combo نباید / داشته باشد');
    };

    scope.get('/api/admin/combos', async () => {
      const stats = ctx.comboRuns.stats();
      return store.listCombos().map((c) => comboView(c, stats));
    });

    scope.post('/api/admin/combos', async (req) => {
      const body = parseBody(comboSchema, req.body);
      checkComboName(body.name);
      const c = store.createCombo(body);
      logs.event('info', 'admin', `Combo "${c.name}" created (${c.models.length} models)`);
      return comboView(c);
    });

    scope.put('/api/admin/combos/:id', async (req) => {
      const id = idParam(req);
      if (!store.getCombo(id)) throw new HttpError(404, 'Combo یافت نشد');
      const body = parseBody(comboSchema.partial(), req.body);
      if (body.name) checkComboName(body.name, id);
      return comboView(store.updateCombo(id, body)!);
    });

    scope.delete('/api/admin/combos/:id', async (req) => {
      const id = idParam(req);
      const c = store.getCombo(id);
      if (!c || !store.deleteCombo(id)) throw new HttpError(404, 'Combo یافت نشد');
      logs.event('info', 'admin', `Combo "${c.name}" deleted`);
      return { ok: true };
    });

    // Real combo execution through the router engine (same path as /v1/chat/completions).
    scope.post('/api/admin/combos/:id/test', async (req) => {
      const c = store.getCombo(idParam(req));
      if (!c) throw new HttpError(404, 'Combo یافت نشد');
      if (!c.enabled) throw new HttpError(400, 'Combo غیرفعال است');
      const body = parseBody(z.object({ prompt: z.string().max(2000).optional(), maxTokens: z.number().int().min(1).max(4096).optional() }).default({}), req.body ?? {});
      const greq: GatewayRequest = {
        endpoint: 'chat',
        model: c.name,
        stream: false,
        json: { model: c.name, messages: [{ role: 'user', content: body.prompt?.trim() || 'Reply with the single word: OK' }], max_tokens: body.maxTokens ?? 16 }
      };
      const started = Date.now();
      const result = await engine.execute(greq, { signal: new AbortController().signal });
      const meta = result.meta;
      const latencyMs = Date.now() - started;
      const runId = ctx.comboRuns.record(meta, { ts: started, source: 'test', apiKeyId: null, stream: false, latencyMs });
      logs.request({
        ts: started, apiKeyId: null, endpoint: 'chat', requestedModel: c.name, resolvedModel: meta.resolvedModel, providerId: meta.providerId,
        providerKeyId: meta.providerKeyId, statusCode: meta.statusCode, success: meta.success, stream: false, promptTokens: meta.usage?.promptTokens ?? 0,
        completionTokens: meta.usage?.completionTokens ?? 0, tokensEstimated: meta.tokensEstimated, latencyMs, ttfbMs: meta.ttfbMs,
        retries: meta.retries, fallbacks: meta.fallbacks, cost: meta.cost, error: meta.error ? `[combo-test] ${meta.error}` : null, clientIp: 'panel', comboId: c.id
      });
      const out =
        result.kind === 'json'
          ? String(result.body?.choices?.[0]?.message?.content ?? '').slice(0, 500)
          : result.kind === 'error'
            ? null
            : '(non-JSON response)';
      return {
        ok: meta.success,
        runId,
        status: meta.statusCode,
        latencyMs,
        finalModel: meta.resolvedModel,
        provider: meta.providerName,
        attempts: meta.attempts,
        fallbacks: meta.fallbacks,
        retries: meta.retries,
        usage: meta.usage,
        trail: meta.trail,
        output: out,
        error: result.kind === 'error' ? sanitizeError(result.body.error.message) : null
      };
    });

    scope.get('/api/admin/combo-runs', async (req) => {
      const q = parseBody(
        z.object({
          page: z.coerce.number().int().min(1).max(100000).default(1),
          pageSize: z.coerce.number().int().min(5).max(200).default(25),
          comboId: z.coerce.number().int().positive().optional(),
          status: z.enum(['success', 'failed', '']).optional(),
          source: z.enum(['api', 'test', '']).optional()
        }),
        req.query
      );
      return ctx.comboRuns.list({ ...q, status: q.status || undefined, source: q.source || undefined });
    });

    // ---------- aliases ----------
    scope.get('/api/admin/aliases', async () => store.listAliases());

    scope.post('/api/admin/aliases', async (req) => {
      const body = parseBody(aliasSchema, req.body);
      if (store.listAliases().some((a) => a.name === body.name)) throw new HttpError(409, 'Alias با این نام وجود دارد');
      if (store.listCombos().some((c) => c.name === body.name)) throw new HttpError(409, 'یک Combo با این نام وجود دارد');
      return store.createAlias(body);
    });

    scope.put('/api/admin/aliases/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(aliasSchema.partial(), req.body);
      if (body.name && store.listAliases().some((a) => a.name === body.name && a.id !== id)) throw new HttpError(409, 'Alias با این نام وجود دارد');
      if (body.name && store.listCombos().some((c) => c.name === body.name)) throw new HttpError(409, 'یک Combo با این نام وجود دارد');
      const a = store.updateAlias(id, body);
      if (!a) throw new HttpError(404, 'Alias یافت نشد');
      return a;
    });

    scope.delete('/api/admin/aliases/:id', async (req) => {
      if (!store.deleteAlias(idParam(req))) throw new HttpError(404, 'Alias یافت نشد');
      return { ok: true };
    });

    // ---------- router ----------
    scope.get('/api/admin/router/settings', async () => settings.router);

    scope.put('/api/admin/router/settings', async (req) => {
      const body = parseBody(patchOf(routerSettingsSchema), req.body);
      const next = settings.updateRouter(body);
      logs.event('info', 'admin', 'Router settings updated', body as Record<string, unknown>);
      return next;
    });

    scope.get('/api/admin/router/state', async () => {
      const snap = store.snapshot();
      const rows: any[] = [];
      for (const p of snap.providers) {
        const keys = snap.keys.filter((k) => k.providerId === p.id);
        const pool: Array<ProviderKey | null> = keys.length ? keys : [null];
        for (const k of pool) {
          const cid = circuitIdFor(p, k);
          const hid = healthIdFor(p, k);
          const h = engine.health.get(hid);
          const cd = engine.cooldowns.get(hid);
          rows.push({
            providerId: p.id,
            provider: p.name,
            providerEnabled: p.enabled,
            keyId: k?.id ?? null,
            key: k?.label ?? null,
            keyEnabled: k?.enabled ?? true,
            circuit: engine.circuits.snapshot(cid),
            cooldownUntil: cd && cd > Date.now() ? cd : null,
            latencyMs: h.latencyEwma != null ? Math.round(h.latencyEwma) : null,
            ttfbMs: h.ttfbEwma != null ? Math.round(h.ttfbEwma) : null,
            successRate: Math.round(h.successEwma * 100),
            samples: h.samples,
            inFlight: h.inFlight,
            score: Number(engine.health.score(hid).toFixed(3))
          });
        }
      }
      return { items: rows, inflight: engine.inflightCount };
    });

    scope.post('/api/admin/router/preview', async (req) => {
      const body = parseBody(
        z.object({ model: z.string().trim().min(1).max(300), stream: z.boolean().optional(), tools: z.boolean().optional(), vision: z.boolean().optional(), endpoint: z.enum(['chat', 'embeddings', 'responses', 'images', 'completions']).optional() }),
        req.body
      );
      const json: Record<string, any> = { model: body.model, messages: [{ role: 'user', content: body.vision ? [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] : 'x' }] };
      if (body.tools) json.tools = [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }];
      return engine.preview({ endpoint: body.endpoint ?? 'chat', model: body.model, stream: !!body.stream, json });
    });

    scope.post('/api/admin/router/health-check', async () => {
      const out = [];
      for (const p of store.listProviders().filter((x) => x.enabled)) {
        const results = await healthChecker.checkProvider(p);
        out.push({ provider: p.name, ok: results.filter((r) => r.result.ok).length, total: results.length });
      }
      return { ok: true, results: out };
    });

    // ---------- API keys ----------
    scope.get('/api/admin/api-keys', async () => store.listApiKeys());

    scope.post('/api/admin/api-keys', async (req) => {
      const body = parseBody(apiKeySchema, req.body);
      const { apiKey, secret } = apiKeys.create(body);
      logs.event('info', 'admin', `API key "${apiKey.name}" created (${apiKey.prefix}…)`);
      return { ...apiKey, secret };
    });

    scope.put('/api/admin/api-keys/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(apiKeySchema.partial().extend({ status: z.enum(['active', 'revoked']).optional() }), req.body);
      const k = store.updateApiKey(id, body);
      if (!k) throw new HttpError(404, 'کلید یافت نشد');
      apiKeys.invalidate(id);
      if (body.status) logs.event('info', 'admin', `API key "${k.name}" ${body.status === 'revoked' ? 'revoked' : 'activated'}`);
      return k;
    });

    scope.get('/api/admin/api-keys/:id/usage', async (req) => {
      const id = idParam(req);
      const key = store.getApiKey(id);
      if (!key) throw new HttpError(404, 'کلید یافت نشد');
      const q = parseBody(z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('7d') }), req.query);
      logs.flush();
      const r = { ...rangeFromPreset(q.range), apiKeyId: id };
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0); // same UTC day window the daily request limit uses
      return {
        key,
        range: q.range,
        bucketMs: r.bucketMs,
        totals: analytics.totals(r),
        series: analytics.timeseries(r, r.bucketMs),
        models: analytics.byModel(r, 10),
        providers: analytics.byProvider(r),
        today: store.countApiKeyRequestsSince(id, dayStart.getTime())
      };
    });

    scope.post('/api/admin/api-keys/:id/regenerate', async (req) => {
      const r = apiKeys.regenerate(idParam(req));
      if (!r) throw new HttpError(404, 'کلید یافت نشد');
      logs.event('info', 'admin', `API key "${r.apiKey.name}" regenerated`);
      return { ...r.apiKey, secret: r.secret };
    });

    scope.post('/api/admin/api-keys/:id/reset-usage', async (req) => {
      const id = idParam(req);
      const k = store.resetApiKeyUsage(id);
      if (!k) throw new HttpError(404, 'کلید یافت نشد');
      apiKeys.resetUsage(id);
      return k;
    });

    scope.delete('/api/admin/api-keys/:id', async (req) => {
      const id = idParam(req);
      if (!store.deleteApiKey(id)) throw new HttpError(404, 'کلید یافت نشد');
      apiKeys.invalidate(id);
      return { ok: true };
    });

    // ---------- requests / analytics / events ----------
    scope.get('/api/admin/requests', async (req) => {
      const q = parseBody(
        z.object({
          page: z.coerce.number().int().min(1).max(100000).default(1),
          pageSize: z.coerce.number().int().min(5).max(200).default(25),
          status: z.enum(['success', 'failed', '']).optional(),
          providerId: z.coerce.number().int().positive().optional(),
          apiKeyId: z.coerce.number().int().positive().optional(),
          model: z.string().max(200).optional(),
          from: z.coerce.number().int().optional(),
          to: z.coerce.number().int().optional(),
          stream: z.enum(['true', 'false', '']).optional()
        }),
        req.query
      );
      logs.flush();
      return analytics.listRequests({ ...q, status: q.status || undefined, stream: q.stream ? q.stream === 'true' : undefined });
    });

    scope.delete('/api/admin/requests', async () => {
      logs.flush();
      const n = ctx.db.prepare('DELETE FROM request_logs').run().changes;
      logs.event('warn', 'admin', `Request history cleared (${n} rows)`);
      return { ok: true, deleted: n };
    });

    scope.get('/api/admin/analytics', async (req) => {
      const q = parseBody(z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('24h'), apiKeyId: z.coerce.number().int().positive().optional() }), req.query);
      logs.flush();
      const r = { ...rangeFromPreset(q.range), apiKeyId: q.apiKeyId };
      return {
        range: q.range,
        totals: analytics.totals(r),
        series: analytics.timeseries(r, r.bucketMs),
        bucketMs: r.bucketMs,
        providers: analytics.byProvider(r),
        models: analytics.byModel(r, 20),
        apiKeys: analytics.byApiKey(r),
        combos: analytics.byCombo(r)
      };
    });

    scope.get('/api/admin/events', async (req) => {
      const q = parseBody(
        z.object({
          page: z.coerce.number().int().min(1).max(100000).default(1),
          pageSize: z.coerce.number().int().min(5).max(200).default(50),
          level: z.enum(['debug', 'info', 'warn', 'error', '']).optional(),
          category: z.string().max(40).optional(),
          search: z.string().max(200).optional()
        }),
        req.query
      );
      logs.flush();
      return analytics.listEvents({ ...q, level: q.level || undefined, category: q.category || undefined, search: q.search || undefined });
    });

    scope.delete('/api/admin/events', async () => {
      logs.flush();
      const n = ctx.db.prepare('DELETE FROM events').run().changes;
      return { ok: true, deleted: n };
    });

    // ---------- settings / system ----------
    scope.get('/api/admin/settings', async () => settings.general);

    scope.put('/api/admin/settings', async (req) => {
      const body = parseBody(patchOf(generalSettingsSchema), req.body);
      if (body.corsOrigins) {
        for (const o of body.corsOrigins) {
          if (o !== '*' && !/^https?:\/\/[^/\s]+$/.test(o)) throw new HttpError(400, `Origin نامعتبر: ${o}`);
        }
      }
      const next = settings.updateGeneral(body);
      logs.event('info', 'admin', 'General settings updated');
      return next;
    });

    scope.get('/api/admin/system', async () => {
      const mem = process.memoryUsage();
      let dbSize = 0;
      for (const f of [ctx.dbFile, `${ctx.dbFile}-wal`]) {
        try {
          dbSize += fs.statSync(f).size;
        } catch {
          /* ignore */
        }
      }
      const counts = ctx.db
        .prepare('SELECT (SELECT COUNT(*) FROM request_logs) AS requests, (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM sessions) AS sessions')
        .get();
      return {
        version: ctx.config.version,
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        uptimeSec: Math.round(process.uptime()),
        memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal },
        dataDir: ctx.config.dataDir,
        dbDriver: ctx.db.driver === 'node' ? 'node:sqlite' : 'sql.js (WASM)',
        basePath: ctx.config.basePath || '/',
        publicUrl: ctx.publicUrl.value?.panelUrl ?? null,
        apiBaseUrl: ctx.publicUrl.value?.apiBaseUrl ?? null,
        port: ctx.config.socketPath ? null : listenPort(ctx),
        portSource: ctx.config.socketPath ? 'socket' : ctx.config.portSource,
        dbSize,
        schemaVersion: schemaVersion(),
        encryptionKeySource: ctx.keySource,
        counts,
        inflight: engine.inflightCount
      };
    });

    scope.get('/api/admin/public-url', async () => {
      const v = ctx.publicUrl.value;
      return {
        panelUrl: v?.panelUrl ?? null,
        apiBaseUrl: v?.apiBaseUrl ?? null,
        source: v?.source ?? null,
        warning: v?.warning ?? null,
        learnedOrigin: ctx.publicUrl.savedOrigin,
        port: ctx.config.socketPath ? null : listenPort(ctx),
        portSource: ctx.config.socketPath ? 'socket' : ctx.config.portSource,
        basePath: ctx.config.basePath || '/'
      };
    });

    scope.post('/api/admin/maintenance/prune', async () => {
      logs.flush();
      const r = ctx.maintenance.prune();
      if (!r) throw new HttpError(500, 'پاک‌سازی ناموفق بود');
      ctx.db.exec('PRAGMA optimize');
      return { ok: true, ...r };
    });

    // ---------- backup ----------
    scope.post('/api/admin/backup/export', async (req, reply) => {
      const body = parseBody(z.object({ passphrase: z.string().min(8, 'رمز فایل باید حداقل ۸ نویسه باشد').max(256).optional() }), req.body);
      const data = exportBackup(ctx, body.passphrase);
      logs.event('info', 'admin', `Backup exported${body.passphrase ? ' (with encrypted provider keys)' : ' (without provider keys)'}`);
      const name = `arshiarouter-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      reply.header('content-disposition', `attachment; filename="${name}"`);
      return data;
    });

    scope.post('/api/admin/backup/preview', { bodyLimit: 50 * 1024 * 1024 }, async (req) => {
      const body = parseBody(z.object({ backup: z.any(), passphrase: z.string().max(256).optional() }), req.body);
      return previewRestore(ctx, body.backup, body.passphrase || undefined);
    });

    scope.post('/api/admin/backup/restore', { bodyLimit: 50 * 1024 * 1024 }, async (req) => {
      const body = parseBody(
        z.object({ backup: z.any(), passphrase: z.string().max(256).optional(), mode: z.enum(['merge', 'replace']).default('merge'), includeSettings: z.boolean().default(false) }),
        req.body
      );
      try {
        const r = applyRestore(ctx, body.backup, { passphrase: body.passphrase || undefined, mode: body.mode, includeSettings: body.includeSettings });
        logs.event('warn', 'admin', `Backup restored (${body.mode})`, r);
        return { ok: true, ...r };
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    });
  });
}

/** Port the server actually listens on (config.port may be 0 in tests). */
function listenPort(ctx: AppContext): number {
  return ctx.listenPort ?? ctx.config.port;
}
