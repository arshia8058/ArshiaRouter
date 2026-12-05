import crypto from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { SecretBox } from '../security/crypto.js';
import { routerSettingsSchema, generalSettingsSchema } from './settings.js';
import { keyHint } from '../db/store.js';

export const BACKUP_FORMAT = 'arshiarouter-backup';

const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(1),
  createdAt: z.number(),
  secrets: z.object({ salt: z.string(), check: z.string() }).nullable(),
  settings: z.object({ router: z.any(), general: z.any() }),
  providers: z.array(
    z.object({
      name: z.string(),
      adapter: z.string(),
      baseUrl: z.string(),
      enabled: z.boolean(),
      priority: z.number(),
      weight: z.number(),
      rpmLimit: z.number(),
      timeoutMs: z.number(),
      options: z.record(z.string(), z.any()).default({}),
      headersEnc: z.string().nullable().optional(),
      keys: z.array(
        z.object({
          label: z.string(),
          keyEnc: z.string().nullable(),
          keyHint: z.string(),
          enabled: z.boolean(),
          priority: z.number(),
          weight: z.number(),
          rpmLimit: z.number(),
          createdAt: z.number()
        })
      ),
      models: z.array(z.record(z.string(), z.any()))
    })
  ),
  aliases: z.array(z.object({ name: z.string(), targets: z.array(z.string()), strategy: z.string().nullable(), enabled: z.boolean(), description: z.string().nullable() })),
  combos: z
    .array(
      z.object({
        name: z.string(),
        description: z.string().nullable(),
        enabled: z.boolean(),
        models: z.array(z.string()),
        retries: z.number().nullable(),
        timeoutMs: z.number(),
        failover: z.enum(['default', 'any', 'none'])
      })
    )
    .optional()
    .default([]),
  apiKeys: z.array(
    z.object({
      name: z.string(),
      prefix: z.string(),
      keyHash: z.string(),
      status: z.string(),
      createdAt: z.number(),
      expiresAt: z.number().nullable(),
      rpmLimit: z.number(),
      dailyRequestLimit: z.number(),
      tokenLimit: z.number(),
      allowedModels: z.array(z.string())
    })
  )
});

export type BackupFile = z.infer<typeof backupSchema>;

/**
 * Export configuration. Provider keys and custom headers are only included when a passphrase is given;
 * they are re-encrypted with a key derived from it (scrypt + AES-256-GCM), so the file is portable.
 */
export function exportBackup(ctx: AppContext, passphrase?: string): BackupFile {
  let pbox: SecretBox | null = null;
  let secrets: BackupFile['secrets'] = null;
  if (passphrase) {
    const salt = crypto.randomBytes(16);
    pbox = SecretBox.fromPassphrase(passphrase, salt);
    secrets = { salt: salt.toString('base64'), check: pbox.encrypt('arshiarouter') };
  }
  const { store } = ctx;
  const providers = store.listProviders().map((p) => ({
    name: p.name,
    adapter: p.adapter,
    baseUrl: p.baseUrl,
    enabled: p.enabled,
    priority: p.priority,
    weight: p.weight,
    rpmLimit: p.rpmLimit,
    timeoutMs: p.timeoutMs,
    options: p.options as Record<string, any>,
    headersEnc: pbox && Object.keys(p.headers).length ? pbox.encrypt(JSON.stringify(p.headers)) : null,
    keys: store.listKeys(p.id).map((k) => ({
      label: k.label,
      keyEnc: pbox ? pbox.encrypt(store.decryptKey(k)) : null,
      keyHint: k.keyHint,
      enabled: k.enabled,
      priority: k.priority,
      weight: k.weight,
      rpmLimit: k.rpmLimit,
      createdAt: k.createdAt
    })),
    models: store
      .listModels()
      .filter((m) => m.providerId === p.id)
      .map((m) => ({
        upstreamId: m.upstreamId,
        displayName: m.displayName,
        category: m.category,
        enabled: m.enabled,
        priority: m.priority,
        weight: m.weight,
        caps: m.caps,
        priceInput: m.priceInput,
        priceOutput: m.priceOutput,
        contextLength: m.contextLength,
        fallbackModel: m.fallbackModel,
        source: m.source
      }))
  }));
  const apiKeys = (ctx.db.prepare('SELECT * FROM api_keys').all() as any[]).map((r) => ({
    name: r.name,
    prefix: r.prefix,
    keyHash: r.key_hash,
    status: r.status,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    rpmLimit: r.rpm_limit,
    dailyRequestLimit: r.daily_request_limit,
    tokenLimit: r.token_limit,
    allowedModels: JSON.parse(r.allowed_models || '[]')
  }));
  return {
    format: BACKUP_FORMAT,
    version: 1,
    createdAt: Date.now(),
    secrets,
    settings: ctx.settings.get(),
    providers,
    aliases: store.listAliases().map((a) => ({ name: a.name, targets: a.targets, strategy: a.strategy, enabled: a.enabled, description: a.description })),
    combos: store.listCombos().map((c) => ({ name: c.name, description: c.description, enabled: c.enabled, models: c.models, retries: c.retries, timeoutMs: c.timeoutMs, failover: c.failover })),
    apiKeys
  };
}

export interface RestorePreview {
  valid: boolean;
  error?: string;
  createdAt?: number;
  hasSecrets: boolean;
  secretsUnlocked: boolean;
  counts: { providers: number; keys: number; models: number; aliases: number; apiKeys: number };
  conflicts: { providers: string[]; aliases: string[]; apiKeys: number };
}

function openBackup(raw: unknown, passphrase?: string): { file: BackupFile; pbox: SecretBox | null; error?: string } | { error: string } {
  const parsed = backupSchema.safeParse(raw);
  if (!parsed.success) return { error: 'فایل پشتیبان معتبر نیست: ' + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  const file = parsed.data;
  let pbox: SecretBox | null = null;
  if (file.secrets && passphrase) {
    const box = SecretBox.fromPassphrase(passphrase, Buffer.from(file.secrets.salt, 'base64'));
    try {
      if (box.decrypt(file.secrets.check) === 'arshiarouter') pbox = box;
    } catch {
      return { file, pbox: null, error: 'رمز فایل پشتیبان نادرست است' };
    }
  }
  return { file, pbox };
}

export function previewRestore(ctx: AppContext, raw: unknown, passphrase?: string): RestorePreview {
  const o = openBackup(raw, passphrase);
  const empty = { providers: 0, keys: 0, models: 0, aliases: 0, apiKeys: 0 };
  if (!('file' in o)) return { valid: false, error: o.error, hasSecrets: false, secretsUnlocked: false, counts: empty, conflicts: { providers: [], aliases: [], apiKeys: 0 } };
  const { file, pbox } = o;
  const providerNames = new Set(ctx.store.listProviders().map((p) => p.name));
  const aliasNames = new Set(ctx.store.listAliases().map((a) => a.name));
  const hashes = new Set((ctx.db.prepare('SELECT key_hash FROM api_keys').all() as any[]).map((r) => r.key_hash));
  return {
    valid: !o.error,
    error: o.error,
    createdAt: file.createdAt,
    hasSecrets: !!file.secrets,
    secretsUnlocked: !!pbox,
    counts: {
      providers: file.providers.length,
      keys: file.providers.reduce((n, p) => n + p.keys.length, 0),
      models: file.providers.reduce((n, p) => n + p.models.length, 0),
      aliases: file.aliases.length,
      apiKeys: file.apiKeys.length
    },
    conflicts: {
      providers: file.providers.filter((p) => providerNames.has(p.name)).map((p) => p.name),
      aliases: file.aliases.filter((a) => aliasNames.has(a.name)).map((a) => a.name),
      apiKeys: file.apiKeys.filter((k) => hashes.has(k.keyHash)).length
    }
  };
}

export function applyRestore(ctx: AppContext, raw: unknown, opts: { passphrase?: string; mode: 'merge' | 'replace'; includeSettings: boolean }) {
  const o = openBackup(raw, opts.passphrase);
  if (!('file' in o)) throw new Error(o.error);
  if (o.error) throw new Error(o.error);
  const { file, pbox } = o;
  const { store, db, box } = ctx;
  const result = { providers: 0, keys: 0, keysSkipped: 0, models: 0, aliases: 0, combos: 0, apiKeys: 0 };
  db.transaction(() => {
    if (opts.mode === 'replace') {
      db.exec('DELETE FROM combos; DELETE FROM aliases; DELETE FROM models; DELETE FROM provider_keys; DELETE FROM providers; DELETE FROM api_keys;');
    }
    const existing = new Set(store.listProviders().map((p) => p.name));
    for (const p of file.providers) {
      if (existing.has(p.name)) continue;
      let headers: Record<string, string> = {};
      if (p.headersEnc && pbox) {
        try {
          headers = JSON.parse(pbox.decrypt(p.headersEnc));
        } catch {
          headers = {};
        }
      }
      const created = store.createProvider({
        name: p.name, adapter: p.adapter, baseUrl: p.baseUrl, enabled: p.enabled, priority: p.priority, weight: p.weight,
        rpmLimit: p.rpmLimit, timeoutMs: p.timeoutMs, headers, options: p.options
      });
      result.providers++;
      for (const k of p.keys) {
        if (!k.keyEnc || !pbox) {
          result.keysSkipped++;
          continue;
        }
        const plain = pbox.decrypt(k.keyEnc);
        store.insertRawKey(created.id, {
          label: k.label, key_enc: box.encrypt(plain), key_hint: keyHint(plain), enabled: k.enabled ? 1 : 0, priority: k.priority,
          weight: k.weight, rpm_limit: k.rpmLimit, created_at: k.createdAt, last_error: null, last_error_at: null, last_used_at: null,
          cooldown_until: null, success_count: 0, failure_count: 0
        });
        result.keys++;
      }
      for (const m of p.models) {
        if (typeof m.upstreamId !== 'string') continue;
        store.createModel({
          providerId: created.id, upstreamId: m.upstreamId, displayName: m.displayName ?? null, category: m.category ?? 'chat',
          enabled: m.enabled !== false, priority: m.priority ?? 100, weight: m.weight ?? 1, caps: m.caps ?? {}, priceInput: m.priceInput ?? null,
          priceOutput: m.priceOutput ?? null, contextLength: m.contextLength ?? null, fallbackModel: m.fallbackModel ?? null,
          source: m.source === 'auto' ? 'auto' : 'manual'
        });
        result.models++;
      }
    }
    const aliasNames = new Set(store.listAliases().map((a) => a.name));
    for (const a of file.aliases) {
      if (aliasNames.has(a.name)) continue;
      store.createAlias(a);
      result.aliases++;
    }
    const comboNames = new Set(store.listCombos().map((c) => c.name));
    for (const c of file.combos ?? []) {
      if (comboNames.has(c.name)) continue;
      store.createCombo(c);
      result.combos++;
    }
    const hashes = new Set((db.prepare('SELECT key_hash FROM api_keys').all() as any[]).map((r) => r.key_hash));
    for (const k of file.apiKeys) {
      if (hashes.has(k.keyHash)) continue;
      const created = store.createApiKey(
        { name: k.name, expiresAt: k.expiresAt, rpmLimit: k.rpmLimit, dailyRequestLimit: k.dailyRequestLimit, tokenLimit: k.tokenLimit, allowedModels: k.allowedModels },
        k.prefix,
        k.keyHash
      );
      if (k.status === 'revoked') store.updateApiKey(created.id, { status: 'revoked' });
      result.apiKeys++;
    }
    if (opts.includeSettings || opts.mode === 'replace') {
      const r = routerSettingsSchema.safeParse(file.settings.router);
      const g = generalSettingsSchema.safeParse(file.settings.general);
      if (r.success) ctx.settings.updateRouter(r.data);
      if (g.success) ctx.settings.updateGeneral(g.data);
    }
  })();
  ctx.apiKeys.invalidate();
  return result;
}
