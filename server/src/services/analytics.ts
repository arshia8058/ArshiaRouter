import type { DB } from '../db/database.js';

export interface RangeQuery {
  from: number;
  to: number;
  /** Restrict to one ArshiaRouter API key. */
  apiKeyId?: number;
}

const k = (r: RangeQuery) => r.apiKeyId ?? null;

export function rangeFromPreset(preset: string | undefined, now = Date.now()): RangeQuery & { bucketMs: number } {
  switch (preset) {
    case '1h':
      return { from: now - 3600_000, to: now, bucketMs: 60_000 * 2 };
    case '7d':
      return { from: now - 7 * 86_400_000, to: now, bucketMs: 6 * 3600_000 };
    case '30d':
      return { from: now - 30 * 86_400_000, to: now, bucketMs: 86_400_000 };
    case '24h':
    default:
      return { from: now - 86_400_000, to: now, bucketMs: 3600_000 };
  }
}

export class AnalyticsService {
  constructor(private readonly db: DB) {}

  totals(r: RangeQuery) {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(success),0) AS success,
                COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END),0) AS failed,
                COALESCE(SUM(prompt_tokens),0) AS promptTokens,
                COALESCE(SUM(completion_tokens),0) AS completionTokens,
                COALESCE(AVG(CASE WHEN success = 1 THEN latency_ms END),0) AS avgLatency,
                COALESCE(AVG(CASE WHEN success = 1 THEN ttfb_ms END),0) AS avgTtfb,
                COALESCE(SUM(cost),0) AS cost,
                COALESCE(SUM(retries),0) AS retries,
                COALESCE(SUM(fallbacks),0) AS fallbacks
         FROM request_logs WHERE ts >= ? AND ts < ? AND (? IS NULL OR api_key_id = ?)`
      )
      .get(r.from, r.to, k(r), k(r)) as Record<string, number>;
  }

  timeseries(r: RangeQuery, bucketMs: number) {
    const rows = this.db
      .prepare(
        `SELECT (ts / ?) * ? AS bucket, COUNT(*) AS requests, SUM(success) AS success,
                SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed,
                SUM(prompt_tokens) AS promptTokens, SUM(completion_tokens) AS completionTokens,
                AVG(CASE WHEN success = 1 THEN latency_ms END) AS avgLatency, SUM(cost) AS cost
         FROM request_logs WHERE ts >= ? AND ts < ? AND (? IS NULL OR api_key_id = ?) GROUP BY bucket ORDER BY bucket`
      )
      .all(bucketMs, bucketMs, r.from, r.to, k(r), k(r)) as any[];
    const byBucket = new Map(rows.map((x) => [x.bucket, x]));
    const out: any[] = [];
    const start = Math.floor(r.from / bucketMs) * bucketMs;
    for (let b = start; b < r.to; b += bucketMs) {
      const x = byBucket.get(b);
      out.push({
        t: b,
        requests: x?.requests ?? 0,
        success: x?.success ?? 0,
        failed: x?.failed ?? 0,
        promptTokens: x?.promptTokens ?? 0,
        completionTokens: x?.completionTokens ?? 0,
        avgLatency: Math.round(x?.avgLatency ?? 0),
        cost: x?.cost ?? 0
      });
    }
    return out;
  }

  byProvider(r: RangeQuery) {
    return this.db
      .prepare(
        `SELECT l.provider_id AS providerId, COALESCE(p.name, '—') AS name, COUNT(*) AS requests, SUM(l.success) AS success,
                SUM(l.prompt_tokens) AS promptTokens, SUM(l.completion_tokens) AS completionTokens,
                AVG(CASE WHEN l.success = 1 THEN l.latency_ms END) AS avgLatency, AVG(CASE WHEN l.success = 1 THEN l.ttfb_ms END) AS avgTtfb,
                SUM(l.cost) AS cost, SUM(l.retries) AS retries, SUM(l.fallbacks) AS fallbacks
         FROM request_logs l LEFT JOIN providers p ON p.id = l.provider_id
         WHERE l.ts >= ? AND l.ts < ? AND l.provider_id IS NOT NULL AND (? IS NULL OR l.api_key_id = ?)
         GROUP BY l.provider_id ORDER BY requests DESC`
      )
      .all(r.from, r.to, k(r), k(r));
  }

  byModel(r: RangeQuery, limit = 20) {
    return this.db
      .prepare(
        `SELECT COALESCE(resolved_model, requested_model) AS model, COUNT(*) AS requests, SUM(success) AS success,
                SUM(prompt_tokens) AS promptTokens, SUM(completion_tokens) AS completionTokens,
                AVG(CASE WHEN success = 1 THEN latency_ms END) AS avgLatency, SUM(cost) AS cost
         FROM request_logs WHERE ts >= ? AND ts < ? AND (? IS NULL OR api_key_id = ?) GROUP BY model ORDER BY requests DESC LIMIT ?`
      )
      .all(r.from, r.to, k(r), k(r), limit);
  }

  byCombo(r: RangeQuery) {
    return this.db
      .prepare(
        `SELECT l.combo_id AS comboId, COALESCE(c.name, 'حذف‌شده') AS name, COUNT(*) AS requests, SUM(l.success) AS success,
                SUM(l.fallbacks) AS fallbacks, AVG(CASE WHEN l.success = 1 THEN l.latency_ms END) AS avgLatency,
                SUM(l.prompt_tokens + l.completion_tokens) AS tokens
         FROM request_logs l LEFT JOIN combos c ON c.id = l.combo_id
         WHERE l.ts >= ? AND l.ts < ? AND l.combo_id IS NOT NULL AND (? IS NULL OR l.api_key_id = ?)
         GROUP BY l.combo_id ORDER BY requests DESC`
      )
      .all(r.from, r.to, k(r), k(r));
  }

  byApiKey(r: RangeQuery) {
    return this.db
      .prepare(
        `SELECT l.api_key_id AS apiKeyId, COALESCE(k.name, CASE WHEN l.api_key_id IS NULL THEN 'بدون کلید' ELSE 'حذف‌شده' END) AS name,
                COUNT(*) AS requests, SUM(l.success) AS success, SUM(l.prompt_tokens + l.completion_tokens) AS tokens, SUM(l.cost) AS cost
         FROM request_logs l LEFT JOIN api_keys k ON k.id = l.api_key_id
         WHERE l.ts >= ? AND l.ts < ? GROUP BY l.api_key_id ORDER BY requests DESC LIMIT 50`
      )
      .all(r.from, r.to);
  }

  recentErrors(limit = 8) {
    return this.db
      .prepare(
        `SELECT l.id, l.ts, l.requested_model AS model, COALESCE(p.name, '—') AS provider, l.status_code AS status, l.error
         FROM request_logs l LEFT JOIN providers p ON p.id = l.provider_id WHERE l.success = 0 ORDER BY l.ts DESC LIMIT ?`
      )
      .all(limit);
  }

  listRequests(q: {
    page: number;
    pageSize: number;
    status?: 'success' | 'failed';
    providerId?: number;
    apiKeyId?: number;
    model?: string;
    from?: number;
    to?: number;
    stream?: boolean;
  }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.status === 'success') where.push('l.success = 1');
    if (q.status === 'failed') where.push('l.success = 0');
    if (q.providerId) {
      where.push('l.provider_id = ?');
      params.push(q.providerId);
    }
    if (q.apiKeyId) {
      where.push('l.api_key_id = ?');
      params.push(q.apiKeyId);
    }
    if (q.model) {
      where.push('(l.requested_model LIKE ? ESCAPE \'\\\' OR l.resolved_model LIKE ? ESCAPE \'\\\')');
      const like = `%${q.model.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
      params.push(like, like);
    }
    if (q.from) {
      where.push('l.ts >= ?');
      params.push(q.from);
    }
    if (q.to) {
      where.push('l.ts < ?');
      params.push(q.to);
    }
    if (q.stream != null) {
      where.push('l.stream = ?');
      params.push(q.stream ? 1 : 0);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) c FROM request_logs l ${w}`).get(...params) as { c: number }).c;
    const rows = this.db
      .prepare(
        `SELECT l.*, p.name AS provider_name, k.name AS api_key_name, pk.label AS provider_key_label
         FROM request_logs l
         LEFT JOIN providers p ON p.id = l.provider_id
         LEFT JOIN api_keys k ON k.id = l.api_key_id
         LEFT JOIN provider_keys pk ON pk.id = l.provider_key_id
         ${w} ORDER BY l.ts DESC, l.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, q.pageSize, (q.page - 1) * q.pageSize) as any[];
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        ts: r.ts,
        endpoint: r.endpoint,
        requestedModel: r.requested_model,
        resolvedModel: r.resolved_model,
        provider: r.provider_name,
        providerId: r.provider_id,
        providerKey: r.provider_key_label,
        apiKey: r.api_key_name,
        apiKeyId: r.api_key_id,
        statusCode: r.status_code,
        success: !!r.success,
        stream: !!r.stream,
        promptTokens: r.prompt_tokens,
        completionTokens: r.completion_tokens,
        tokensEstimated: !!r.tokens_estimated,
        latencyMs: r.latency_ms,
        ttfbMs: r.ttfb_ms,
        retries: r.retries,
        fallbacks: r.fallbacks,
        cost: r.cost,
        error: r.error,
        clientIp: r.client_ip
      }))
    };
  }

  listEvents(q: { page: number; pageSize: number; level?: string; category?: string; search?: string }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.level) {
      where.push('level = ?');
      params.push(q.level);
    }
    if (q.category) {
      where.push('category = ?');
      params.push(q.category);
    }
    if (q.search) {
      where.push("message LIKE ? ESCAPE '\\'");
      params.push(`%${q.search.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) c FROM events ${w}`).get(...params) as { c: number }).c;
    const items = (this.db.prepare(`SELECT * FROM events ${w} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`).all(...params, q.pageSize, (q.page - 1) * q.pageSize) as any[]).map((e) => ({
      id: e.id,
      ts: e.ts,
      level: e.level,
      category: e.category,
      message: e.message,
      meta: e.meta ? safeParse(e.meta) : null
    }));
    const categories = (this.db.prepare('SELECT DISTINCT category FROM events ORDER BY category').all() as any[]).map((r) => r.category);
    return { total, page: q.page, pageSize: q.pageSize, items, categories };
  }
}

function safeParse(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
