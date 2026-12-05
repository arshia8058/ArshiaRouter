import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError, idParam, parseBody, requireSession } from './common.js';
import { getAdapter, listAdapters, PRESETS } from '../adapters/registry.js';
import { validateBaseUrl, SsrfError } from '../security/ssrf.js';
import { routerSettingsSchema, generalSettingsSchema, STRATEGIES } from '../services/settings.js';
import { AnalyticsService, rangeFromPreset } from '../services/analytics.js';
import { exportBackup, previewRestore, applyRestore } from '../services/backup.js';
import { circuitIdFor, healthIdFor } from '../router/planner.js';
import type { Provider, ProviderKey } from '../types.js';
import type { GatewayRequest } from '../adapters/types.js';
import { schemaVersion } from '../db/database.js';

const providerName = z.string().trim().min(1).max(48).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'فقط حروف انگلیسی، عدد و . _ - (بدون فاصله و /)');
const headerRecord = z
  .record(z.string().max(4000))
  .refine((h) => Object.keys(h).length <= 30, 'حداکثر ۳۰ هدر')
  .refine((h) => Object.keys(h).every((k) => /^[A-Za-z0-9-]{1,100}$/.test(k)), 'نام هدر نامعتبر است');

const providerSchema = z.object({
  name: providerName,
  adapter: z.string().min(1).max(40),
  baseUrl: z.string().trim().min(1).max(500),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(100000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  rpmLimit: z.number().int().min(0).max(1_000_000).optional(),
  timeoutMs: z.number().int().min(0).max(900_000).optional(),
  headers: headerRecord.optional(),
  options: z
    .object({ streamUsage: z.boolean().optional(), anthropicVersion: z.string().max(40).optional(), note: z.string().max(500).optional() })
    .optional(),
  apiKey: z.string().trim().max(4000).optional(),
  keyLabel: z.string().trim().max(60).optional()
});

const keySchema = z.object({
  label: z.string().trim().min(1).max(60),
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

const apiKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresAt: z.number().int().positive().nullable().optional(),
  rpmLimit: z.number().int().min(0).max(1_000_000).optional(),
  dailyRequestLimit: z.number().int().min(0).max(100_000_000).optional(),
  tokenLimit: z.number().int().min(0).max(1e13).optional(),
  allowedModels: z.array(z.string().trim().min(1).max(300)).max(500).optional()
});

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { store, settings, engine, healthChecker, logs, apiKeys } = ctx;
  const analytics = new AnalyticsService(ctx.db);

  const checkUrl = (url: string) => {
    try {
      return validateBaseUrl(url, settings.general.allowPrivateProviderUrls).toString().replace(/\/+$/, '');
    } catch (e) {
      if (e instanceof SsrfError) throw new HttpError(400, e.message);
      throw e;
    }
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
      options: p.options,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      keys,
      modelCount,
      status: providerStatus(p, keys),
      keylessCircuit: keys.length === 0 ? engine.circuits.snapshot(circuitIdFor(p, null)) : null,
      lastProbe: keyless,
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
      presets: PRESETS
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
        models: { total: models.length, enabled: models.filter((m) => m.enabled).length, aliases: store.listAliases().length },
        apiKeys: { total: store.listApiKeys().length, active: store.listApiKeys().filter((k) => k.status === 'active').length },
        series: analytics.timeseries(r, r.bucketMs),
        topModels: analytics.byModel(r, 5),
        recentErrors: analytics.recentErrors(6),
        inflight: engine.inflightCount,
        uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000)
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
      const p = store.createProvider({ ...body, baseUrl });
      if (body.apiKey) store.createKey(p.id, { label: body.keyLabel || 'کلید اصلی', key: body.apiKey });
      logs.event('info', 'admin', `Provider "${p.name}" created`);
      return providerView(store.getProvider(p.id)!);
    });

    scope.put('/api/admin/providers/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(providerSchema.partial().omit({ apiKey: true, keyLabel: true }), req.body);
      const cur = store.getProvider(id);
      if (!cur) throw new HttpError(404, 'Provider یافت نشد');
      if (body.adapter && !getAdapter(body.adapter)) throw new HttpError(400, 'Adapter نامعتبر است');
      if (body.name && body.name !== cur.name && store.getProviderByName(body.name)) throw new HttpError(409, 'Provider با این نام وجود دارد');
      const patch: any = { ...body };
      if (body.baseUrl) patch.baseUrl = checkUrl(body.baseUrl);
      // headers: keep existing values for header names sent with empty value
      if (body.headers) {
        const merged: Record<string, string> = {};
        for (const [k, v] of Object.entries(body.headers)) merged[k] = v === '' && cur.headers[k] ? cur.headers[k] : v;
        patch.headers = merged;
      }
      const p = store.updateProvider(id, patch)!;
      logs.event('info', 'admin', `Provider "${p.name}" updated`);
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
      const body = parseBody(z.object({ adapter: z.string(), baseUrl: z.string().max(500), apiKey: z.string().max(4000).optional(), headers: headerRecord.optional() }), req.body);
      if (!getAdapter(body.adapter)) throw new HttpError(400, 'Adapter نامعتبر است');
      const baseUrl = checkUrl(body.baseUrl);
      const draft: Provider = {
        id: 0, name: 'draft', adapter: body.adapter, baseUrl, enabled: true, priority: 0, weight: 1, rpmLimit: 0, timeoutMs: 0,
        headers: body.headers ?? {}, options: {}, createdAt: 0, updatedAt: 0
      };
      const r = await healthChecker.probe(draft, null, body.apiKey ?? '');
      return { ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error, modelCount: r.models.length, models: r.models.slice(0, 50).map((m) => m.id) };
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
        results.push({ keyId: k?.id ?? null, label: k?.label ?? null, ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error, modelCount: r.models.length });
      }
      logs.event(results.every((r) => r.ok) ? 'info' : 'warn', 'admin', `Connection test for "${p.name}": ${results.filter((r) => r.ok).length}/${results.length} OK`);
      return { ok: results.some((r) => r.ok), results };
    });

    scope.post('/api/admin/providers/:id/sync-models', async (req) => {
      const p = store.getProvider(idParam(req));
      if (!p) throw new HttpError(404, 'Provider یافت نشد');
      const keys = store.listKeys(p.id).filter((k) => k.enabled);
      const pool: Array<ProviderKey | null> = keys.length ? keys : [null];
      let lastError = 'هیچ کلید فعالی وجود ندارد';
      for (const k of pool) {
        const r = await healthChecker.probe(p, k);
        if (r.ok) {
          const res = store.syncModels(p.id, r.models);
          logs.event('info', 'admin', `Synced models for "${p.name}": ${res.added} new / ${res.total} reported`);
          return { ok: true, ...res };
        }
        lastError = r.error ?? 'خطا';
      }
      throw new HttpError(502, `دریافت مدل‌ها ناموفق بود: ${lastError}`);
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
      const dup = ctx.db.prepare('SELECT id FROM models WHERE provider_id = ? AND upstream_id = ?').get(body.providerId, body.upstreamId);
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

    scope.post('/api/admin/models/:id/test', async (req) => {
      const m = store.getModel(idParam(req));
      if (!m) throw new HttpError(404, 'مدل یافت نشد');
      const p = store.getProvider(m.providerId)!;
      const model = `${p.name}/${m.upstreamId}`;
      const greq: GatewayRequest =
        m.category === 'embedding'
          ? { endpoint: 'embeddings', model, stream: false, json: { model, input: 'ArshiaRouter test' } }
          : { endpoint: 'chat', model, stream: false, json: { model, messages: [{ role: 'user', content: 'Reply with the single word: OK' }], max_tokens: 16 } };
      const started = Date.now();
      const controller = new AbortController();
      const result = await engine.execute(greq, { signal: controller.signal });
      const meta = result.meta;
      logs.request({
        ts: started, apiKeyId: null, endpoint: greq.endpoint, requestedModel: model, resolvedModel: meta.resolvedModel, providerId: meta.providerId,
        providerKeyId: meta.providerKeyId, statusCode: meta.statusCode, success: meta.success, stream: false, promptTokens: meta.usage?.promptTokens ?? 0,
        completionTokens: meta.usage?.completionTokens ?? 0, tokensEstimated: meta.tokensEstimated, latencyMs: Date.now() - started, ttfbMs: meta.ttfbMs,
        retries: meta.retries, fallbacks: meta.fallbacks, cost: meta.cost, error: meta.error ? `[test] ${meta.error}` : null, clientIp: 'panel'
      });
      if (result.kind === 'json') {
        const text = result.body?.choices?.[0]?.message?.content ?? (Array.isArray(result.body?.data) ? `embedding dims: ${result.body.data[0]?.embedding?.length ?? '?'}` : '');
        return { ok: true, latencyMs: Date.now() - started, provider: meta.providerName, output: String(text ?? '').slice(0, 300), usage: meta.usage };
      }
      if (result.kind === 'error') return { ok: false, latencyMs: Date.now() - started, error: result.body.error.message, status: result.status };
      return { ok: true, latencyMs: Date.now() - started, provider: meta.providerName, output: '(binary response)' };
    });

    // ---------- aliases ----------
    scope.get('/api/admin/aliases', async () => store.listAliases());

    scope.post('/api/admin/aliases', async (req) => {
      const body = parseBody(aliasSchema, req.body);
      if (store.listAliases().some((a) => a.name === body.name)) throw new HttpError(409, 'Alias با این نام وجود دارد');
      return store.createAlias(body);
    });

    scope.put('/api/admin/aliases/:id', async (req) => {
      const id = idParam(req);
      const body = parseBody(aliasSchema.partial(), req.body);
      if (body.name && store.listAliases().some((a) => a.name === body.name && a.id !== id)) throw new HttpError(409, 'Alias با این نام وجود دارد');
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
      const body = parseBody(routerSettingsSchema.partial(), req.body);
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
      const q = parseBody(z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('24h') }), req.query);
      logs.flush();
      const r = rangeFromPreset(q.range);
      return {
        range: q.range,
        totals: analytics.totals(r),
        series: analytics.timeseries(r, r.bucketMs),
        bucketMs: r.bucketMs,
        providers: analytics.byProvider(r),
        models: analytics.byModel(r, 20),
        apiKeys: analytics.byApiKey(r)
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
      const body = parseBody(generalSettingsSchema.partial(), req.body);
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
      const r = logs.prune(settings.general.logRetentionDays, settings.general.eventRetentionDays);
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
