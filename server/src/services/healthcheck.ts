import type { Store } from '../db/store.js';
import type { SettingsService } from './settings.js';
import type { HttpClient } from './http.js';
import { readText } from './http.js';
import type { RouterEngine } from '../router/engine.js';
import type { LogService } from './logging.js';
import { getAdapter } from '../adapters/registry.js';
import type { Provider, ProviderKey } from '../types.js';
import { classifyHttpError, classifyNetworkError, diagnoseFailure, FAILURE_HINTS } from '../router/errors.js';
import type { FailureCategory } from '../router/errors.js';
import type { GatewayRequest, ProviderAdapter, RemoteModel } from '../adapters/types.js';
import { circuitIdFor } from '../router/planner.js';

export interface ProbeResult {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  models: RemoteModel[];
  error: string | null;
  at: number;
  /** Why it failed, for the panel: auth / base_url / protocol_mismatch / dns / … (null when ok). */
  category?: FailureCategory | null;
  hint?: string | null;
}

function withDiagnosis(r: ProbeResult, stage: 'models' | 'chat', contentType?: string): ProbeResult {
  if (r.ok) return { ...r, category: null, hint: null };
  const category = diagnoseFailure({ status: r.status, message: r.error ?? '', stage, contentType });
  return { ...r, category, hint: FAILURE_HINTS[category] };
}

/** Active health monitoring + connection tests + model discovery. */
export class HealthChecker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  readonly lastProbe = new Map<string, ProbeResult>();

  constructor(
    private readonly store: Store,
    private readonly settings: SettingsService,
    private readonly http: HttpClient,
    private readonly engine: RouterEngine,
    private readonly logs: LogService
  ) {}

  async probe(provider: Provider, key: ProviderKey | null, apiKeyOverride?: string): Promise<ProbeResult> {
    const adapter = getAdapter(provider.adapter);
    const chatOnly = !!adapter?.canListModels && !adapter.canListModels(provider);
    const r = await this.probeRaw(provider, key, apiKeyOverride);
    return withDiagnosis(r, chatOnly ? 'chat' : 'models', (r as any).contentType);
  }

  private async probeRaw(provider: Provider, key: ProviderKey | null, apiKeyOverride?: string): Promise<ProbeResult & { contentType?: string }> {
    const adapter = getAdapter(provider.adapter);
    const at = Date.now();
    if (!adapter) return { ok: false, status: null, latencyMs: 0, models: [], error: `Unknown adapter ${provider.adapter}`, at };
    let apiKey = apiKeyOverride ?? '';
    if (!apiKeyOverride && key) {
      try {
        apiKey = this.store.decryptKey(key);
      } catch {
        return { ok: false, status: null, latencyMs: 0, models: [], error: 'کلید قابل رمزگشایی نیست', at };
      }
    }
    if (adapter.canListModels && !adapter.canListModels(provider)) return this.probeChat(provider, adapter, apiKey, at);
    const req = adapter.buildListModels(provider, apiKey);
    const t0 = Date.now();
    try {
      const res = await this.http.send(req, { headersTimeoutMs: Math.min(30_000, this.settings.router.requestTimeoutMs), bodyTimeoutMs: 30_000 });
      const text = await readText(res.body, 8 * 1024 * 1024);
      const latencyMs = Date.now() - t0;
      if (res.status < 200 || res.status >= 300) {
        const err = classifyHttpError(res.status, text, res.headers);
        return { ok: false, status: res.status, latencyMs, models: [], error: `${err.kind}: ${err.message}`, at };
      }
      const contentType = String(res.headers['content-type'] ?? '');
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, status: res.status, latencyMs, models: [], error: `پاسخ لیست مدل‌ها JSON نیست (content-type: ${contentType || 'نامشخص'}): ${text.replace(/\s+/g, ' ').slice(0, 120)}`, at, contentType };
      }
      const models = adapter.parseListModels(json, provider);
      const recognised = Array.isArray(json) || Array.isArray(json?.data) || Array.isArray(json?.models) || provider.adapter === 'custom-http';
      if (!models.length && !recognised) {
        return { ok: false, status: res.status, latencyMs, models: [], error: `پاسخ JSON است اما لیست مدل این پروتکل نیست: ${text.replace(/\s+/g, ' ').slice(0, 160)}`, at, contentType };
      }
      return { ok: true, status: res.status, latencyMs, models, error: null, at };
    } catch (e) {
      const err = classifyNetworkError(e);
      return { ok: false, status: null, latencyMs: Date.now() - t0, models: [], error: err.message, at };
    }
  }

  /**
   * Connection test for providers without a model-list endpoint: send a real (tiny) chat request
   * to the default model (or the first registered model) and require a 2xx answer that maps to content.
   */
  private async probeChat(provider: Provider, adapter: ProviderAdapter, apiKey: string, at: number): Promise<ProbeResult> {
    const model =
      provider.options?.defaultModel?.trim() ||
      this.store.listModels().find((m) => m.providerId === provider.id && m.enabled)?.upstreamId ||
      '';
    if (!model) return { ok: false, status: null, latencyMs: 0, models: [], error: 'این Provider مسیر لیست مدل ندارد؛ برای تست اتصال یک «مدل پیش‌فرض» یا مدل دستی تعریف کنید', at };
    const t0 = Date.now();
    try {
      const greq: GatewayRequest = { endpoint: 'chat', model, stream: false, json: { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 } };
      const req = adapter.buildRequest({ provider, apiKey, upstreamModel: model, streamUsage: false }, greq);
      const res = await this.http.send(req, { headersTimeoutMs: Math.min(60_000, this.settings.router.requestTimeoutMs), bodyTimeoutMs: 60_000 });
      const text = await readText(res.body, 4 * 1024 * 1024);
      const latencyMs = Date.now() - t0;
      if (res.status < 200 || res.status >= 300) {
        const err = classifyHttpError(res.status, text, res.headers);
        return { ok: false, status: res.status, latencyMs, models: [], error: `${err.kind}: ${err.message}`, at };
      }
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, status: res.status, latencyMs, models: [], error: 'پاسخ JSON معتبر نیست', at };
      }
      const out = adapter.transformResponse({ provider, apiKey, upstreamModel: model, streamUsage: false }, greq, json);
      if (!out?.choices?.length) return { ok: false, status: res.status, latencyMs, models: [], error: 'پاسخ شامل محتوای قابل‌تبدیل نیست', at };
      return { ok: true, status: res.status, latencyMs, models: [], error: null, at };
    } catch (e) {
      const err = e instanceof Error && !(e as any).code ? { message: e.message } : classifyNetworkError(e);
      return { ok: false, status: null, latencyMs: Date.now() - t0, models: [], error: err.message, at };
    }
  }

  /** Probe one provider (all keys or keyless) and update circuits for auto-recovery. */
  async checkProvider(provider: Provider): Promise<Array<{ keyId: number | null; result: ProbeResult }>> {
    const snap = this.store.snapshot();
    const keys = snap.keys.filter((k) => k.providerId === provider.id && k.enabled);
    const adapter = getAdapter(provider.adapter);
    const pool: Array<ProviderKey | null> = keys.length ? keys : adapter && !adapter.requiresKey ? [null] : [];
    const out: Array<{ keyId: number | null; result: ProbeResult }> = [];
    for (const key of pool) {
      const result = await this.probe(provider, key);
      const cid = circuitIdFor(provider, key);
      this.lastProbe.set(cid, result);
      const state = this.engine.circuits.state(cid);
      if (result.ok && state !== 'closed') {
        this.engine.circuits.reset(cid);
        this.logs.event('info', 'health', `Auto-recovered ${provider.name}${key ? ` [${key.label}]` : ''} after successful health check`);
      } else if (!result.ok) {
        if (key) this.store.recordKeyOutcome(key.id, false, `health: ${result.error}`);
        this.logs.event('warn', 'health', `Health check failed for ${provider.name}${key ? ` [${key.label}]` : ''}: ${result.error}`);
      }
      out.push({ keyId: key?.id ?? null, result });
    }
    return out;
  }

  async runOnce() {
    if (this.running) return;
    this.running = true;
    try {
      for (const p of this.store.snapshot().providers.filter((x) => x.enabled)) {
        await this.checkProvider(p);
      }
    } finally {
      this.running = false;
    }
  }

  start() {
    this.schedule();
    this.settings.onChange(() => this.schedule());
  }

  private schedule() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const sec = this.settings.router.healthCheckIntervalSec;
    if (sec > 0) {
      this.timer = setInterval(() => {
        this.runOnce().catch((e) => this.logs.event('error', 'health', `Health check loop error: ${(e as Error).message}`));
      }, sec * 1000);
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
