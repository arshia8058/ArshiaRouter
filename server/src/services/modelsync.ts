import type { Store } from '../db/store.js';
import type { SettingsService } from './settings.js';
import type { HealthChecker } from './healthcheck.js';
import { redact, type LogService } from './logging.js';
import type { ProviderKey } from '../types.js';
import { getAdapter } from '../adapters/registry.js';

export type SyncTrigger = 'manual' | 'create' | 'key' | 'update' | 'enable';

export interface SyncOutcome {
  ok: true;
  added: number;
  total: number;
  existing: number;
  missing: number;
  removed: number;
}

/** What the panel shows on a provider card (persisted, survives restarts). */
export interface SyncStatus {
  state: 'running' | 'done';
  ok: boolean | null;
  at: number;
  trigger: SyncTrigger;
  added?: number;
  total?: number;
  error?: string;
}

export class ModelSyncError extends Error {}

/**
 * Model discovery for providers ("Fetch models"), shared by the manual button and the automatic
 * background sync that runs when a provider is created, gets a key, has its URL/protocol changed
 * or is re-enabled — so a new provider's models reach `/v1/models` (and clients such as Hermes
 * Agent) without anyone pressing "Fetch models". One sync per provider at a time: a call that
 * arrives while one is running joins it.
 */
export class ModelSyncService {
  private readonly inflight = new Map<number, Promise<SyncOutcome>>();
  private readonly running = new Map<number, SyncStatus>();
  /** A follow-up sync queued behind a running one because the provider changed meanwhile (one per provider). */
  private readonly queued = new Map<number, Promise<SyncOutcome>>();
  private stopped = false;

  constructor(
    private readonly store: Store,
    private readonly settings: SettingsService,
    private readonly health: HealthChecker,
    private readonly logs: LogService
  ) {}

  stop() {
    this.stopped = true;
  }

  status(providerId: number): SyncStatus | null {
    const r = this.running.get(providerId);
    if (r) return r;
    try {
      const raw = this.settings.getState(`provider-sync:${providerId}`);
      return raw ? (JSON.parse(raw) as SyncStatus) : null;
    } catch {
      return null;
    }
  }

  /** True when the provider's protocol has a model-list endpoint (custom HTTP without a models path has none). */
  canList(providerId: number): boolean {
    const p = this.store.getProvider(providerId);
    if (!p) return false;
    const a = getAdapter(p.adapter);
    return !!a && (!a.canListModels || a.canListModels(p));
  }

  /** Fire-and-forget background sync (never throws, never blocks the caller). */
  auto(providerId: number, trigger: Exclude<SyncTrigger, 'manual'>): void {
    if (this.stopped || !this.settings.router.autoSyncModels) return;
    const p = this.store.getProvider(providerId);
    if (!p || !p.enabled || !this.canList(providerId)) return;
    // the provider just changed (URL, key, protocol...): a sync already running read the old settings
    this.sync(providerId, { trigger, fresh: true }).catch(() => undefined);
  }

  async sync(providerId: number, opts: { pruneMissing?: boolean; trigger?: SyncTrigger; fresh?: boolean } = {}): Promise<SyncOutcome> {
    const cur = this.inflight.get(providerId);
    if (cur) {
      if (!opts.pruneMissing && !opts.fresh) return cur;
      if (!opts.pruneMissing) {
        // run once more after the current sync, with the provider's new settings (coalesced)
        let q = this.queued.get(providerId);
        if (!q) {
          q = cur
            .catch(() => undefined)
            .then(() => {
              this.queued.delete(providerId);
              return this.stopped ? Promise.reject(new ModelSyncError('stopped')) : this.sync(providerId, { trigger: opts.trigger });
            });
          this.queued.set(providerId, q);
        }
        return q;
      }
      await cur.catch(() => undefined); // a prune needs a fresh list of its own
    }
    const trigger = opts.trigger ?? 'manual';
    const job = this.run(providerId, !!opts.pruneMissing, trigger);
    this.inflight.set(providerId, job);
    this.running.set(providerId, { state: 'running', ok: null, at: Date.now(), trigger });
    try {
      return await job;
    } finally {
      if (this.inflight.get(providerId) === job) {
        this.inflight.delete(providerId);
        this.running.delete(providerId);
      }
    }
  }

  private save(providerId: number, s: SyncStatus) {
    if (this.stopped) return;
    try {
      this.settings.setState(`provider-sync:${providerId}`, JSON.stringify(s));
    } catch {
      /* status is best-effort */
    }
  }

  private async run(providerId: number, pruneMissing: boolean, trigger: SyncTrigger): Promise<SyncOutcome> {
    const p = this.store.getProvider(providerId);
    if (!p) throw new ModelSyncError('Provider یافت نشد');
    const keys = this.store.listKeys(p.id).filter((k) => k.enabled);
    const pool: Array<ProviderKey | null> = keys.length ? keys : [null];
    let lastError = 'هیچ کلید فعالی وجود ندارد';
    let lastHint = '';
    for (const k of pool) {
      const r = await this.health.probe(p, k);
      if (this.stopped) throw new ModelSyncError('stopped');
      if (r.ok) {
        if (!this.store.getProvider(p.id)) throw new ModelSyncError('Provider یافت نشد'); // deleted meanwhile
        const res = this.store.syncModels(p.id, r.models);
        // models the provider no longer reports (auto-discovered only; manual models are kept)
        const reported = new Set(r.models.map((m) => m.id));
        const missing = this.store.listModels().filter((m) => m.providerId === p.id && m.source === 'auto' && !reported.has(m.upstreamId));
        let removed = 0;
        if (pruneMissing) for (const m of missing) removed += this.store.deleteModel(m.id) ? 1 : 0;
        this.logs.event('info', 'admin', `Synced models for "${p.name}"${trigger === 'manual' ? '' : ` (automatic: ${trigger})`}: ${res.added} new / ${res.total} reported${removed ? `, ${removed} removed` : ''}`);
        this.save(p.id, { state: 'done', ok: true, at: Date.now(), trigger, added: res.added, total: res.total });
        return { ok: true, ...res, missing: pruneMissing ? 0 : missing.length, removed };
      }
      // upstream errors can echo the API key ("Incorrect API key provided: sk-…"): this text is persisted and shown
      lastError = redact(r.error ?? 'خطا');
      lastHint = redact(r.hint ?? '');
    }
    const msg = `دریافت مدل‌ها ناموفق بود: ${lastError}${lastHint ? ` — ${lastHint}` : ''}`;
    this.save(p.id, { state: 'done', ok: false, at: Date.now(), trigger, error: msg.slice(0, 500) });
    if (trigger !== 'manual') this.logs.event('warn', 'admin', `Automatic model sync for "${p.name}" (${trigger}) failed: ${lastError}`.slice(0, 500));
    throw new ModelSyncError(msg);
  }
}
