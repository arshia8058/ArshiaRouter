import { z } from 'zod';
import type { DB } from '../db/database.js';

export const STRATEGIES = ['priority', 'round_robin', 'weighted', 'least_latency', 'cost', 'health'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const routerSettingsSchema = z.object({
  strategy: z.enum(STRATEGIES).default('priority'),
  maxAttempts: z.number().int().min(1).max(20).default(6),
  maxRetriesPerCandidate: z.number().int().min(0).max(5).default(1),
  retryBackoffMs: z.number().int().min(0).max(30_000).default(250),
  retryBackoffMaxMs: z.number().int().min(0).max(60_000).default(4_000),
  fallbackEnabled: z.boolean().default(true),
  modelFallbackEnabled: z.boolean().default(true),
  connectTimeoutMs: z.number().int().min(500).max(120_000).default(10_000),
  requestTimeoutMs: z.number().int().min(1_000).max(900_000).default(120_000),
  streamIdleTimeoutMs: z.number().int().min(1_000).max(900_000).default(90_000),
  circuitFailureThreshold: z.number().int().min(1).max(100).default(3),
  circuitOpenMs: z.number().int().min(1_000).max(3_600_000).default(30_000),
  circuitMaxOpenMs: z.number().int().min(1_000).max(86_400_000).default(600_000),
  circuitHalfOpenProbes: z.number().int().min(1).max(10).default(1),
  rateLimitCooldownMs: z.number().int().min(0).max(3_600_000).default(30_000),
  quotaCooldownMs: z.number().int().min(0).max(86_400_000).default(3_600_000),
  authCooldownMs: z.number().int().min(0).max(86_400_000).default(600_000),
  healthCheckIntervalSec: z.number().int().min(0).max(86_400).default(300),
  skipCapabilityMismatch: z.boolean().default(true),
  streamUsage: z.boolean().default(true),
  /** Allow `stream: true` requests through the gateway. */
  streamingEnabled: z.boolean().default(true),
  /** Model / alias / combo used when a request omits `model` or sends "default" / "auto". Empty = model required. */
  defaultModel: z.string().trim().max(300).default(''),
  /**
   * What to do with a bare model id that no provider has registered (e.g. typed manually in Hermes):
   * `all` = try every enabled provider in priority order with the id forwarded unchanged (404/unknown-model
   * answers fail over); `provider` = send it to `unknownModelProvider`; `reject` = 404 (pre-1.5 behaviour).
   */
  unknownModelRouting: z.enum(['all', 'provider', 'reject']).default('all'),
  unknownModelProvider: z.string().trim().max(128).default(''),
  /**
   * Fetch a provider's model list in the background when it is created, gets a key, has its URL /
   * protocol changed or is re-enabled, so its models show up in `/v1/models` without a manual
   * "Fetch models". Newly discovered models are enabled.
   */
  autoSyncModels: z.boolean().default(true)
});

export const generalSettingsSchema = z.object({
  instanceName: z.string().min(1).max(60).default('ArshiaRouter'),
  requireApiKey: z.boolean().default(true),
  logRetentionDays: z.number().int().min(1).max(3650).default(30),
  eventRetentionDays: z.number().int().min(1).max(3650).default(30),
  corsOrigins: z.array(z.string().max(200)).max(50).default([]),
  allowPrivateProviderUrls: z.boolean().default(false),
  sessionTtlHours: z.number().int().min(1).max(24 * 90).default(24 * 7),
  adminRateLimitPerMin: z.number().int().min(30).max(100_000).default(600),
  gatewayRateLimitPerMinPerIp: z.number().int().min(0).max(1_000_000).default(0),
  maxRequestBodyMb: z.number().int().min(1).max(100).default(25)
});

export type RouterSettings = z.infer<typeof routerSettingsSchema>;
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;
export interface AllSettings {
  router: RouterSettings;
  general: GeneralSettings;
}

export class SettingsService {
  private cache: AllSettings;
  private listeners: Array<(s: AllSettings) => void> = [];

  constructor(private readonly db: DB) {
    this.cache = this.load();
  }

  private read(key: string): unknown {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return {};
    try {
      return JSON.parse(row.value);
    } catch {
      return {};
    }
  }

  private load(): AllSettings {
    const router = routerSettingsSchema.safeParse(this.read('router'));
    const general = generalSettingsSchema.safeParse(this.read('general'));
    return {
      router: router.success ? router.data : routerSettingsSchema.parse({}),
      general: general.success ? general.data : generalSettingsSchema.parse({})
    };
  }

  get(): AllSettings {
    return this.cache;
  }

  get router(): RouterSettings {
    return this.cache.router;
  }

  get general(): GeneralSettings {
    return this.cache.general;
  }

  updateRouter(patch: Partial<RouterSettings>): RouterSettings {
    const next = routerSettingsSchema.parse({ ...this.cache.router, ...patch });
    this.write('router', next);
    this.cache = { ...this.cache, router: next };
    this.emit();
    return next;
  }

  updateGeneral(patch: Partial<GeneralSettings>): GeneralSettings {
    const next = generalSettingsSchema.parse({ ...this.cache.general, ...patch });
    this.write('general', next);
    this.cache = { ...this.cache, general: next };
    this.emit();
    return next;
  }

  reload(): void {
    this.cache = this.load();
    this.emit();
  }

  /** Small internal key/value state stored next to the settings (not part of backups). */
  getState(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(`state:${key}`) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setState(key: string, value: string): void {
    this.write(`state:${key}`, value, true);
  }

  onChange(fn: (s: AllSettings) => void): void {
    this.listeners.push(fn);
  }

  private emit() {
    for (const l of this.listeners) l(this.cache);
  }

  private write(key: string, value: unknown, raw = false) {
    this.db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, raw ? String(value) : JSON.stringify(value));
  }
}
