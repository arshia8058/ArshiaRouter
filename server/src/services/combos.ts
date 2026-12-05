import type { DB } from '../db/database.js';
import type { ExecMeta } from '../router/engine.js';
import { redact } from './logging.js';

export interface ComboRun {
  id: number;
  comboId: number;
  ts: number;
  source: 'api' | 'test';
  apiKeyId: number | null;
  stream: boolean;
  success: boolean;
  statusCode: number;
  finalModel: string | null;
  providerId: number | null;
  attempts: number;
  fallbacks: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  trail: unknown[];
  error: string | null;
}

/** Persisted execution history of combo models. */
export class ComboRunService {
  private ins;
  constructor(private readonly db: DB) {
    this.ins = db.prepare(
      `INSERT INTO combo_runs(combo_id, ts, source, api_key_id, stream, success, status_code, final_model, provider_id, attempts, fallbacks, latency_ms,
        prompt_tokens, completion_tokens, trail, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
  }

  record(meta: ExecMeta, o: { ts: number; source: 'api' | 'test'; apiKeyId: number | null; stream: boolean; latencyMs: number }): number | null {
    if (!meta.comboId) return null;
    try {
      const info = this.ins.run(
        meta.comboId, o.ts, o.source, o.apiKeyId, o.stream ? 1 : 0, meta.success ? 1 : 0, meta.statusCode, meta.success ? meta.resolvedModel : meta.resolvedModel ?? null,
        meta.providerId, meta.attempts, meta.fallbacks, o.latencyMs, meta.usage?.promptTokens ?? 0, meta.usage?.completionTokens ?? 0,
        redact(JSON.stringify(meta.trail ?? [])).slice(0, 8000), meta.error ? redact(meta.error).slice(0, 1000) : null
      );
      return Number(info.lastInsertRowid);
    } catch {
      return null; // combo deleted meanwhile (FK) — history is best effort
    }
  }

  private map = (r: any): ComboRun => ({
    id: r.id,
    comboId: r.combo_id,
    ts: r.ts,
    source: r.source,
    apiKeyId: r.api_key_id,
    stream: !!r.stream,
    success: !!r.success,
    statusCode: r.status_code,
    finalModel: r.final_model,
    providerId: r.provider_id,
    attempts: r.attempts,
    fallbacks: r.fallbacks,
    latencyMs: r.latency_ms,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    trail: (() => {
      try {
        return JSON.parse(r.trail);
      } catch {
        return [];
      }
    })(),
    error: r.error
  });

  list(q: { comboId?: number; status?: 'success' | 'failed'; source?: 'api' | 'test'; page: number; pageSize: number }) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.comboId) (where.push('combo_id = ?'), args.push(q.comboId));
    if (q.status) (where.push('success = ?'), args.push(q.status === 'success' ? 1 : 0));
    if (q.source) (where.push('source = ?'), args.push(q.source));
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) c FROM combo_runs ${w}`).get(...args) as { c: number }).c;
    const rows = this.db.prepare(`SELECT * FROM combo_runs ${w} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`).all(...args, q.pageSize, (q.page - 1) * q.pageSize);
    return { total, page: q.page, pageSize: q.pageSize, items: rows.map(this.map) };
  }

  /** Aggregate per combo for list views. */
  stats(): Map<number, { runs: number; ok: number; avgLatencyMs: number; lastTs: number | null; lastModel: string | null; lastSuccess: boolean | null }> {
    const out = new Map();
    const rows = this.db
      .prepare('SELECT combo_id, COUNT(*) runs, SUM(success) ok, AVG(latency_ms) lat, MAX(ts) last FROM combo_runs GROUP BY combo_id')
      .all() as any[];
    const lastQ = this.db.prepare('SELECT final_model, success FROM combo_runs WHERE combo_id = ? ORDER BY ts DESC, id DESC LIMIT 1');
    for (const r of rows) {
      const l = lastQ.get(r.combo_id) as any;
      out.set(r.combo_id, { runs: r.runs, ok: r.ok ?? 0, avgLatencyMs: Math.round(r.lat ?? 0), lastTs: r.last, lastModel: l?.final_model ?? null, lastSuccess: l ? !!l.success : null });
    }
    return out;
  }
}
