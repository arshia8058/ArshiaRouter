import type { DB } from './database.js';
import type { SecretBox } from '../security/crypto.js';
import { COMBO_FAILOVER } from '../types.js';
import type {
  Combo, ComboFailover, Alias, ApiKey, Model, ModelCaps, ModelRow, Provider, ProviderKey, ProviderKeyRow, ProviderOptions, ProviderRow
} from '../types.js';

function parseJson<T>(s: string | null | undefined, def: T): T {
  if (!s) return def;
  try {
    return JSON.parse(s) as T;
  } catch {
    return def;
  }
}

export function keyHint(key: string): string {
  const k = key.trim();
  return k.length <= 8 ? '••••' : `${k.slice(0, 3)}…${k.slice(-4)}`;
}

export interface ProviderInput {
  name: string;
  adapter: string;
  baseUrl: string;
  enabled?: boolean;
  priority?: number;
  weight?: number;
  rpmLimit?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  options?: ProviderOptions;
}

export interface ProviderKeyInput {
  label: string;
  key?: string;
  enabled?: boolean;
  priority?: number;
  weight?: number;
  rpmLimit?: number;
}

export interface ModelInput {
  providerId: number;
  upstreamId: string;
  displayName?: string | null;
  category?: string;
  enabled?: boolean;
  priority?: number;
  weight?: number;
  caps?: ModelCaps;
  priceInput?: number | null;
  priceOutput?: number | null;
  contextLength?: number | null;
  fallbackModel?: string | null;
  source?: 'auto' | 'manual';
}

export interface AliasInput {
  name: string;
  targets: string[];
  strategy?: string | null;
  enabled?: boolean;
  description?: string | null;
}

export interface ComboInput {
  name: string;
  description?: string | null;
  enabled?: boolean;
  models: string[];
  retries?: number | null;
  timeoutMs?: number;
  failover?: ComboFailover;
}

export interface ApiKeyInput {
  name: string;
  expiresAt?: number | null;
  rpmLimit?: number;
  dailyRequestLimit?: number;
  tokenLimit?: number;
  allowedModels?: string[];
}

/**
 * Data access layer. All statements are prepared / parameterised.
 * Keeps an in-memory catalog snapshot (providers, keys, models, aliases) for the router hot path.
 */
export class Store {
  private version = 0;
  private snapshotCache: { version: number; data: CatalogSnapshot } | null = null;
  private changeListeners: Array<() => void> = [];

  constructor(readonly db: DB, private readonly box: SecretBox) {}

  onCatalogChange(fn: () => void) {
    this.changeListeners.push(fn);
  }

  private touch() {
    this.version++;
    this.snapshotCache = null;
    for (const l of this.changeListeners) l();
  }

  // ---------- mapping ----------
  private mapProvider = (r: ProviderRow): Provider => ({
    id: r.id,
    name: r.name,
    adapter: r.adapter,
    baseUrl: r.base_url,
    enabled: !!r.enabled,
    priority: r.priority,
    weight: r.weight,
    rpmLimit: r.rpm_limit,
    timeoutMs: r.timeout_ms,
    headers: r.headers_enc ? parseJson<Record<string, string>>(this.safeDecrypt(r.headers_enc), {}) : {},
    options: parseJson<ProviderOptions>(r.options, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  });

  private mapKey = (r: ProviderKeyRow): ProviderKey => ({
    id: r.id,
    providerId: r.provider_id,
    label: r.label,
    keyEnc: r.key_enc,
    keyHint: r.key_hint,
    enabled: !!r.enabled,
    priority: r.priority,
    weight: r.weight,
    rpmLimit: r.rpm_limit,
    lastError: r.last_error,
    lastErrorAt: r.last_error_at,
    lastUsedAt: r.last_used_at,
    cooldownUntil: r.cooldown_until,
    successCount: r.success_count,
    failureCount: r.failure_count,
    createdAt: r.created_at
  });

  private mapModel = (r: ModelRow): Model => ({
    id: r.id,
    providerId: r.provider_id,
    upstreamId: r.upstream_id,
    displayName: r.display_name,
    category: r.category,
    enabled: !!r.enabled,
    priority: r.priority,
    weight: r.weight,
    caps: parseJson<ModelCaps>(r.caps, {}),
    priceInput: r.price_input,
    priceOutput: r.price_output,
    contextLength: r.context_length,
    fallbackModel: r.fallback_model,
    source: r.source === 'auto' ? 'auto' : 'manual',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    testStatus: r.test_status ?? null,
    testAt: r.test_at ?? null,
    testLatencyMs: r.test_latency_ms ?? null,
    testError: r.test_error ?? null
  });

  private mapCombo = (r: any): Combo => ({
    id: r.id,
    name: r.name,
    description: r.description,
    enabled: !!r.enabled,
    models: parseJson<string[]>(r.models, []),
    retries: r.retries ?? null,
    timeoutMs: r.timeout_ms ?? 0,
    failover: (COMBO_FAILOVER as readonly string[]).includes(r.failover) ? r.failover : 'default',
    createdAt: r.created_at,
    updatedAt: r.updated_at
  });

  private mapAlias = (r: any): Alias => ({
    id: r.id,
    name: r.name,
    targets: parseJson<string[]>(r.targets, []),
    strategy: r.strategy,
    enabled: !!r.enabled,
    description: r.description,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  });

  private mapApiKey = (r: any): ApiKey => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    status: r.status === 'revoked' ? 'revoked' : 'active',
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    rpmLimit: r.rpm_limit,
    dailyRequestLimit: r.daily_request_limit,
    tokenLimit: r.token_limit,
    allowedModels: parseJson<string[]>(r.allowed_models, []),
    requestsTotal: r.requests_total,
    tokensTotal: r.tokens_total,
    costTotal: r.cost_total,
    lastUsedAt: r.last_used_at
  });

  private safeDecrypt(s: string): string {
    try {
      return this.box.decrypt(s);
    } catch {
      return '';
    }
  }

  decryptKey(k: ProviderKey): string {
    return this.box.decrypt(k.keyEnc);
  }

  // ---------- providers ----------
  listProviders(): Provider[] {
    return (this.db.prepare('SELECT * FROM providers ORDER BY priority ASC, id ASC').all() as ProviderRow[]).map(this.mapProvider);
  }

  getProvider(id: number): Provider | undefined {
    const r = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
    return r ? this.mapProvider(r) : undefined;
  }

  getProviderByName(name: string): Provider | undefined {
    const r = this.db.prepare('SELECT * FROM providers WHERE lower(name) = lower(?)').get(name) as ProviderRow | undefined;
    return r ? this.mapProvider(r) : undefined;
  }

  createProvider(input: ProviderInput): Provider {
    const now = Date.now();
    const headers = input.headers && Object.keys(input.headers).length ? this.box.encrypt(JSON.stringify(input.headers)) : null;
    const info = this.db
      .prepare(
        `INSERT INTO providers(name, adapter, base_url, enabled, priority, weight, rpm_limit, timeout_ms, headers_enc, options, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.name, input.adapter, input.baseUrl.replace(/\/+$/, ''), input.enabled === false ? 0 : 1, input.priority ?? 100,
        input.weight ?? 1, input.rpmLimit ?? 0, input.timeoutMs ?? 0, headers, JSON.stringify(input.options ?? {}), now, now
      );
    this.touch();
    return this.getProvider(Number(info.lastInsertRowid))!;
  }

  updateProvider(id: number, patch: Partial<ProviderInput>): Provider | undefined {
    const cur = this.getProvider(id);
    if (!cur) return undefined;
    const next = { ...cur, ...patch, baseUrl: (patch.baseUrl ?? cur.baseUrl).replace(/\/+$/, '') };
    const headers = next.headers && Object.keys(next.headers).length ? this.box.encrypt(JSON.stringify(next.headers)) : null;
    this.db
      .prepare(
        `UPDATE providers SET name=?, adapter=?, base_url=?, enabled=?, priority=?, weight=?, rpm_limit=?, timeout_ms=?, headers_enc=?, options=?, updated_at=? WHERE id=?`
      )
      .run(
        next.name, next.adapter, next.baseUrl, next.enabled ? 1 : 0, next.priority, next.weight, next.rpmLimit, next.timeoutMs,
        headers, JSON.stringify(next.options ?? {}), Date.now(), id
      );
    this.touch();
    return this.getProvider(id);
  }

  deleteProvider(id: number): boolean {
    const r = this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    this.touch();
    return r.changes > 0;
  }

  // ---------- provider keys ----------
  listKeys(providerId?: number): ProviderKey[] {
    const rows = providerId
      ? this.db.prepare('SELECT * FROM provider_keys WHERE provider_id = ? ORDER BY priority, id').all(providerId)
      : this.db.prepare('SELECT * FROM provider_keys ORDER BY provider_id, priority, id').all();
    return (rows as ProviderKeyRow[]).map(this.mapKey);
  }

  getKey(id: number): ProviderKey | undefined {
    const r = this.db.prepare('SELECT * FROM provider_keys WHERE id = ?').get(id) as ProviderKeyRow | undefined;
    return r ? this.mapKey(r) : undefined;
  }

  createKey(providerId: number, input: ProviderKeyInput & { key: string }): ProviderKey {
    const info = this.db
      .prepare(
        `INSERT INTO provider_keys(provider_id, label, key_enc, key_hint, enabled, priority, weight, rpm_limit, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        providerId, input.label, this.box.encrypt(input.key.trim()), keyHint(input.key), input.enabled === false ? 0 : 1,
        input.priority ?? 100, input.weight ?? 1, input.rpmLimit ?? 0, Date.now()
      );
    this.touch();
    return this.getKey(Number(info.lastInsertRowid))!;
  }

  /** Insert a key whose ciphertext is already produced with the instance box (restore). */
  insertRawKey(providerId: number, row: Omit<ProviderKeyRow, 'id' | 'provider_id'>): void {
    this.db
      .prepare(
        `INSERT INTO provider_keys(provider_id, label, key_enc, key_hint, enabled, priority, weight, rpm_limit, created_at, success_count, failure_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`
      )
      .run(providerId, row.label, row.key_enc, row.key_hint, row.enabled, row.priority, row.weight, row.rpm_limit, row.created_at);
    this.touch();
  }

  updateKey(id: number, patch: ProviderKeyInput & { clearError?: boolean }): ProviderKey | undefined {
    const cur = this.getKey(id);
    if (!cur) return undefined;
    const keyEnc = patch.key ? this.box.encrypt(patch.key.trim()) : cur.keyEnc;
    const hint = patch.key ? keyHint(patch.key) : cur.keyHint;
    this.db
      .prepare(
        `UPDATE provider_keys SET label=?, key_enc=?, key_hint=?, enabled=?, priority=?, weight=?, rpm_limit=?,
         last_error = CASE WHEN ? THEN NULL ELSE last_error END, cooldown_until = CASE WHEN ? THEN NULL ELSE cooldown_until END WHERE id=?`
      )
      .run(
        patch.label ?? cur.label, keyEnc, hint, (patch.enabled ?? cur.enabled) ? 1 : 0, patch.priority ?? cur.priority,
        patch.weight ?? cur.weight, patch.rpmLimit ?? cur.rpmLimit, patch.key || patch.clearError ? 1 : 0, patch.key || patch.clearError ? 1 : 0, id
      );
    this.touch();
    return this.getKey(id);
  }

  deleteKey(id: number): boolean {
    const r = this.db.prepare('DELETE FROM provider_keys WHERE id = ?').run(id);
    this.touch();
    return r.changes > 0;
  }

  /** Hot-path outcome recording (does not invalidate the catalog snapshot). */
  recordKeyOutcome(id: number, ok: boolean, error?: string | null, cooldownUntil?: number | null) {
    const now = Date.now();
    if (ok) {
      this.db.prepare('UPDATE provider_keys SET success_count = success_count + 1, last_used_at = ?, cooldown_until = NULL WHERE id = ?').run(now, id);
    } else {
      this.db
        .prepare('UPDATE provider_keys SET failure_count = failure_count + 1, last_used_at = ?, last_error = ?, last_error_at = ?, cooldown_until = COALESCE(?, cooldown_until) WHERE id = ?')
        .run(now, (error ?? 'error').slice(0, 500), now, cooldownUntil ?? null, id);
    }
    const snap = this.snapshotCache?.data;
    const k = snap?.keys.find((x) => x.id === id);
    if (k) {
      k.lastUsedAt = now;
      if (ok) {
        k.successCount++;
        k.cooldownUntil = null;
      } else {
        k.failureCount++;
        k.lastError = (error ?? 'error').slice(0, 500);
        k.lastErrorAt = now;
        if (cooldownUntil) k.cooldownUntil = cooldownUntil;
      }
    }
  }

  // ---------- models ----------
  listModels(): Model[] {
    return (this.db.prepare('SELECT * FROM models ORDER BY upstream_id, priority, id').all() as ModelRow[]).map(this.mapModel);
  }

  getModel(id: number): Model | undefined {
    const r = this.db.prepare('SELECT * FROM models WHERE id = ?').get(id) as ModelRow | undefined;
    return r ? this.mapModel(r) : undefined;
  }

  createModel(input: ModelInput): Model {
    const now = Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO models(provider_id, upstream_id, display_name, category, enabled, priority, weight, caps, price_input, price_output, context_length, fallback_model, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.providerId, input.upstreamId, input.displayName ?? null, input.category ?? 'chat', input.enabled === false ? 0 : 1,
        input.priority ?? 100, input.weight ?? 1, JSON.stringify(input.caps ?? { streaming: true }), input.priceInput ?? null,
        input.priceOutput ?? null, input.contextLength ?? null, input.fallbackModel ?? null, input.source ?? 'manual', now, now
      );
    this.touch();
    return this.getModel(Number(info.lastInsertRowid))!;
  }

  updateModel(id: number, patch: Partial<ModelInput>): Model | undefined {
    const cur = this.getModel(id);
    if (!cur) return undefined;
    const n = { ...cur, ...patch } as Model & Partial<ModelInput>;
    this.db
      .prepare(
        `UPDATE models SET upstream_id=?, display_name=?, category=?, enabled=?, priority=?, weight=?, caps=?, price_input=?, price_output=?, context_length=?, fallback_model=?, updated_at=? WHERE id=?`
      )
      .run(
        n.upstreamId, n.displayName ?? null, n.category, n.enabled ? 1 : 0, n.priority, n.weight, JSON.stringify(n.caps ?? {}),
        n.priceInput ?? null, n.priceOutput ?? null, n.contextLength ?? null, n.fallbackModel || null, Date.now(), id
      );
    this.touch();
    return this.getModel(id);
  }

  /** Turn an auto-discovered row into a manually registered one, applying the given settings. */
  adoptModel(id: number, patch: Partial<ModelInput>): Model | undefined {
    const m = this.updateModel(id, patch);
    if (!m) return undefined;
    this.db.prepare("UPDATE models SET source = 'manual' WHERE id = ?").run(id);
    this.touch();
    return this.getModel(id);
  }

  deleteModel(id: number): boolean {
    const r = this.db.prepare('DELETE FROM models WHERE id = ?').run(id);
    this.touch();
    return r.changes > 0;
  }

  /** Upsert models discovered from a provider. Returns counts. Existing rows keep admin edits. */
  syncModels(providerId: number, remote: Array<{ id: string; contextLength?: number | null; caps?: ModelCaps; category?: string }>) {
    const existing = new Set((this.db.prepare('SELECT upstream_id FROM models WHERE provider_id = ?').all(providerId) as any[]).map((r) => r.upstream_id));
    let added = 0;
    const now = Date.now();
    const ins = this.db.prepare(
      `INSERT INTO models(provider_id, upstream_id, category, enabled, priority, weight, caps, context_length, source, created_at, updated_at)
       VALUES (?, ?, ?, 1, 100, 1, ?, ?, 'auto', ?, ?)`
    );
    const fill = this.db.prepare(
      `UPDATE models SET context_length = ? WHERE provider_id = ? AND upstream_id = ? AND context_length IS NULL AND source = 'auto'`
    );
    this.db.transaction(() => {
      for (const m of remote) {
        if (existing.has(m.id)) {
          if (m.contextLength) fill.run(m.contextLength, providerId, m.id); // metadata the provider started publishing
          continue;
        }
        ins.run(providerId, m.id, m.category ?? 'chat', JSON.stringify(m.caps ?? { streaming: true }), m.contextLength ?? null, now, now);
        added++;
      }
    })();
    this.touch();
    return { added, total: remote.length, existing: existing.size };
  }

  // ---------- aliases ----------
  listAliases(): Alias[] {
    return this.db.prepare('SELECT * FROM aliases ORDER BY name').all().map(this.mapAlias);
  }

  getAlias(id: number): Alias | undefined {
    const r = this.db.prepare('SELECT * FROM aliases WHERE id = ?').get(id);
    return r ? this.mapAlias(r) : undefined;
  }

  createAlias(input: AliasInput): Alias {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO aliases(name, targets, strategy, enabled, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.name, JSON.stringify(input.targets), input.strategy ?? null, input.enabled === false ? 0 : 1, input.description ?? null, now, now);
    this.touch();
    return this.getAlias(Number(info.lastInsertRowid))!;
  }

  updateAlias(id: number, patch: Partial<AliasInput>): Alias | undefined {
    const cur = this.getAlias(id);
    if (!cur) return undefined;
    const n = { ...cur, ...patch };
    this.db
      .prepare('UPDATE aliases SET name=?, targets=?, strategy=?, enabled=?, description=?, updated_at=? WHERE id=?')
      .run(n.name, JSON.stringify(n.targets), n.strategy ?? null, n.enabled ? 1 : 0, n.description ?? null, Date.now(), id);
    this.touch();
    return this.getAlias(id);
  }

  deleteAlias(id: number): boolean {
    const r = this.db.prepare('DELETE FROM aliases WHERE id = ?').run(id);
    this.touch();
    return r.changes > 0;
  }

  /** Persist the outcome of a real access test on the model row (does not bump the catalog version). */
  setModelTestStatus(id: number, status: string, latencyMs: number | null, error: string | null) {
    const now = Date.now();
    this.db.prepare('UPDATE models SET test_status=?, test_at=?, test_latency_ms=?, test_error=? WHERE id=?').run(status, now, latencyMs, error, id);
    const m = this.snapshotCache?.data.models.find((x) => x.id === id);
    if (m) Object.assign(m, { testStatus: status, testAt: now, testLatencyMs: latencyMs, testError: error });
  }

  // ---------- combos ----------
  listCombos(): Combo[] {
    return this.db.prepare('SELECT * FROM combos ORDER BY name').all().map(this.mapCombo);
  }

  getCombo(id: number): Combo | undefined {
    const r = this.db.prepare('SELECT * FROM combos WHERE id = ?').get(id);
    return r ? this.mapCombo(r) : undefined;
  }

  getComboByName(name: string): Combo | undefined {
    const r = this.db.prepare('SELECT * FROM combos WHERE name = ?').get(name);
    return r ? this.mapCombo(r) : undefined;
  }

  createCombo(input: ComboInput): Combo {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO combos(name, description, enabled, models, retries, timeout_ms, failover, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.name, input.description ?? null, input.enabled === false ? 0 : 1, JSON.stringify(input.models), input.retries ?? null, input.timeoutMs ?? 0, input.failover ?? 'default', now, now);
    this.touch();
    return this.getCombo(Number(info.lastInsertRowid))!;
  }

  updateCombo(id: number, patch: Partial<ComboInput>): Combo | undefined {
    const cur = this.getCombo(id);
    if (!cur) return undefined;
    const n = { ...cur, ...patch };
    this.db
      .prepare('UPDATE combos SET name=?, description=?, enabled=?, models=?, retries=?, timeout_ms=?, failover=?, updated_at=? WHERE id=?')
      .run(n.name, n.description ?? null, n.enabled ? 1 : 0, JSON.stringify(n.models), n.retries ?? null, n.timeoutMs ?? 0, n.failover, Date.now(), id);
    this.touch();
    return this.getCombo(id);
  }

  deleteCombo(id: number): boolean {
    const r = this.db.prepare('DELETE FROM combos WHERE id = ?').run(id);
    this.touch();
    return r.changes > 0;
  }

  // ---------- api keys ----------
  listApiKeys(): ApiKey[] {
    return this.db.prepare('SELECT * FROM api_keys ORDER BY id DESC').all().map(this.mapApiKey);
  }

  getApiKey(id: number): ApiKey | undefined {
    const r = this.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id);
    return r ? this.mapApiKey(r) : undefined;
  }

  getApiKeyByHash(hash: string): ApiKey | undefined {
    const r = this.db.prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(hash);
    return r ? this.mapApiKey(r) : undefined;
  }

  createApiKey(input: ApiKeyInput, prefix: string, hash: string): ApiKey {
    const info = this.db
      .prepare(
        `INSERT INTO api_keys(name, prefix, key_hash, status, created_at, expires_at, rpm_limit, daily_request_limit, token_limit, allowed_models)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.name, prefix, hash, Date.now(), input.expiresAt ?? null, input.rpmLimit ?? 0, input.dailyRequestLimit ?? 0,
        input.tokenLimit ?? 0, JSON.stringify(input.allowedModels ?? [])
      );
    return this.getApiKey(Number(info.lastInsertRowid))!;
  }

  updateApiKey(id: number, patch: Partial<ApiKeyInput> & { status?: 'active' | 'revoked' }): ApiKey | undefined {
    const cur = this.getApiKey(id);
    if (!cur) return undefined;
    const n = { ...cur, ...patch };
    this.db
      .prepare('UPDATE api_keys SET name=?, status=?, expires_at=?, rpm_limit=?, daily_request_limit=?, token_limit=?, allowed_models=? WHERE id=?')
      .run(n.name, n.status, n.expiresAt ?? null, n.rpmLimit, n.dailyRequestLimit, n.tokenLimit, JSON.stringify(n.allowedModels ?? []), id);
    return this.getApiKey(id);
  }

  rotateApiKey(id: number, prefix: string, hash: string): ApiKey | undefined {
    this.db.prepare("UPDATE api_keys SET prefix=?, key_hash=?, status='active' WHERE id=?").run(prefix, hash, id);
    return this.getApiKey(id);
  }

  resetApiKeyUsage(id: number): ApiKey | undefined {
    this.db.prepare('UPDATE api_keys SET requests_total=0, tokens_total=0, cost_total=0 WHERE id=?').run(id);
    return this.getApiKey(id);
  }

  deleteApiKey(id: number): boolean {
    return this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id).changes > 0;
  }

  addApiKeyUsage(id: number, requests: number, tokens: number, cost: number, lastUsed: number) {
    this.db
      .prepare('UPDATE api_keys SET requests_total = requests_total + ?, tokens_total = tokens_total + ?, cost_total = cost_total + ?, last_used_at = MAX(COALESCE(last_used_at,0), ?) WHERE id = ?')
      .run(requests, tokens, cost, lastUsed, id);
  }

  countApiKeyRequestsSince(id: number, since: number): number {
    const r = this.db.prepare('SELECT COUNT(*) c FROM request_logs WHERE api_key_id = ? AND ts >= ?').get(id, since) as { c: number };
    return r.c;
  }

  // ---------- catalog snapshot ----------
  snapshot(): CatalogSnapshot {
    if (this.snapshotCache && this.snapshotCache.version === this.version) return this.snapshotCache.data;
    const providers = this.listProviders();
    const data: CatalogSnapshot = {
      version: this.version,
      providers,
      providerById: new Map(providers.map((p) => [p.id, p])),
      providerByName: providerNameMap(providers),
      keys: this.listKeys(),
      models: this.listModels(),
      aliases: this.listAliases(),
      combos: this.listCombos()
    };
    this.snapshotCache = { version: this.version, data };
    return data;
  }
}

/**
 * ASCII, whitespace-free handle for a provider name ("LLMs Relay" → "llms-relay", "رله من" → "p3").
 * Clients such as Hermes Agent reject model ids that contain spaces, and many CLIs mangle non-ASCII,
 * so `/v1/models` also lists `<slug>/<model>` and the resolver accepts it.
 */
export function providerSlug(p: { id: number; name: string }): string {
  const s = p.name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return s || `p${p.id}`;
}

function providerNameMap(providers: Provider[]): Map<string, Provider> {
  const m = new Map<string, Provider>(providers.map((p) => [p.name.toLowerCase(), p]));
  for (const p of providers) {
    const slug = providerSlug(p);
    if (!m.has(slug)) m.set(slug, p); // a real provider name always wins over another provider's slug
  }
  return m;
}

export interface CatalogSnapshot {
  version: number;
  providers: Provider[];
  providerById: Map<number, Provider>;
  providerByName: Map<string, Provider>;
  keys: ProviderKey[];
  models: Model[];
  aliases: Alias[];
  combos: Combo[];
}
