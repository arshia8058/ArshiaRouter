import crypto from 'node:crypto';
import type { Store, ApiKeyInput } from '../db/store.js';
import type { ApiKey } from '../types.js';
import { sha256 } from '../security/crypto.js';
import { SlidingWindowLimiter } from '../security/ratelimit.js';

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const key = `ar-${crypto.randomBytes(24).toString('base64url')}`;
  return { key, prefix: key.slice(0, 10), hash: sha256(key) };
}

export type KeyCheck =
  | { ok: true; key: ApiKey }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

function dayStart(now: number): number {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

/** Matches a model name against allowed patterns: exact, `*`, or prefix wildcard `openai/*`. */
export function modelAllowed(allowed: string[], model: string): boolean {
  if (!allowed.length) return true;
  for (const pat of allowed) {
    if (pat === '*' || pat === model) return true;
    if (pat.endsWith('*') && model.startsWith(pat.slice(0, -1))) return true;
  }
  return false;
}

/**
 * Authenticates gateway API keys and enforces per-key limits.
 * Usage counters are kept in memory (seeded from the DB) so limits apply instantly,
 * while the DB is updated by the batched log writer.
 */
export class ApiKeyService {
  private limiter = new SlidingWindowLimiter(60_000);
  private cache = new Map<string, { key: ApiKey; at: number }>();
  private usage = new Map<number, { day: number; dayCount: number; tokens: number }>();

  constructor(private readonly store: Store) {}

  create(input: ApiKeyInput): { apiKey: ApiKey; secret: string } {
    const g = generateApiKey();
    const apiKey = this.store.createApiKey(input, g.prefix, g.hash);
    return { apiKey, secret: g.key };
  }

  regenerate(id: number): { apiKey: ApiKey; secret: string } | null {
    const g = generateApiKey();
    const apiKey = this.store.rotateApiKey(id, g.prefix, g.hash);
    this.invalidate();
    return apiKey ? { apiKey, secret: g.key } : null;
  }

  invalidate(id?: number) {
    this.cache.clear();
    if (id != null) this.usage.delete(id);
  }

  private lookup(secret: string): ApiKey | undefined {
    const hash = sha256(secret);
    const now = Date.now();
    const c = this.cache.get(hash);
    if (c && now - c.at < 5_000) return c.key;
    const key = this.store.getApiKeyByHash(hash);
    if (key) this.cache.set(hash, { key, at: now });
    else this.cache.delete(hash);
    if (this.cache.size > 5000) this.cache.clear();
    return key;
  }

  private usageFor(key: ApiKey, now: number) {
    const day = dayStart(now);
    let u = this.usage.get(key.id);
    if (!u || u.day !== day) {
      u = { day, dayCount: this.store.countApiKeyRequestsSince(key.id, day), tokens: u ? u.tokens : key.tokensTotal };
      this.usage.set(key.id, u);
    }
    return u;
  }

  check(secret: string | null, model: string | null): KeyCheck {
    if (!secret) return { ok: false, status: 401, code: 'missing_api_key', message: 'Missing API key. Send it as "Authorization: Bearer <key>".' };
    const key = this.lookup(secret);
    if (!key) return { ok: false, status: 401, code: 'invalid_api_key', message: 'Invalid API key.' };
    const now = Date.now();
    if (key.status !== 'active') return { ok: false, status: 401, code: 'api_key_revoked', message: 'This API key has been revoked.' };
    if (key.expiresAt && key.expiresAt <= now) return { ok: false, status: 401, code: 'api_key_expired', message: 'This API key has expired.' };
    if (model && !modelAllowed(key.allowedModels, model)) {
      return { ok: false, status: 403, code: 'model_not_allowed', message: `This API key is not allowed to use model '${model}'.` };
    }
    const u = this.usageFor(key, now);
    if (key.tokenLimit > 0 && u.tokens >= key.tokenLimit) {
      return { ok: false, status: 429, code: 'usage_limit_exceeded', message: 'Token usage limit for this API key has been reached.' };
    }
    if (key.dailyRequestLimit > 0 && u.dayCount >= key.dailyRequestLimit) {
      const retry = Math.ceil((u.day + 86_400_000 - now) / 1000);
      return { ok: false, status: 429, code: 'daily_limit_exceeded', message: 'Daily request limit for this API key has been reached.', retryAfter: retry };
    }
    if (!this.limiter.tryHit(`a${key.id}`, key.rpmLimit, now)) {
      return { ok: false, status: 429, code: 'rate_limit_exceeded', message: 'Rate limit (requests per minute) for this API key exceeded.', retryAfter: 60 };
    }
    u.dayCount++;
    return { ok: true, key };
  }

  /** Record tokens after a request completes (for immediate limit enforcement). */
  addUsage(keyId: number, tokens: number) {
    const u = this.usage.get(keyId);
    if (u) u.tokens += tokens;
  }

  resetUsage(id: number) {
    this.usage.delete(id);
    this.invalidate();
  }

  sweep() {
    this.limiter.sweep();
  }
}
