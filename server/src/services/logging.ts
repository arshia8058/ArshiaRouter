import type { DB } from '../db/database.js';
import type { RequestLogEntry } from '../types.js';

export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

interface EventEntry {
  ts: number;
  level: EventLevel;
  category: string;
  message: string;
  meta: string | null;
}

/** Strip anything that looks like a secret before persisting/printing. */
export function redact(text: string): string {
  return text
    .replace(/(sk|ar|pk|rk)-[A-Za-z0-9_\-]{8,}/g, '$1-***')
    .replace(/(bearer\s+)[A-Za-z0-9._\-]{8,}/gi, '$1***')
    .replace(/("?(api[_-]?key|authorization|x-api-key|password|token)"?\s*[:=]\s*"?)[^",\s}]+/gi, '$1***');
}

/**
 * Batched writer for request logs and system events. Writes are grouped into a single
 * transaction every second (or when the queue grows) to keep CPU and disk I/O low.
 */
/** Upper bound for rows kept in memory per queue while the database keeps failing. */
const MAX_QUEUED_ROWS = 5000;

export class LogService {
  private requests: RequestLogEntry[] = [];
  private events: EventEntry[] = [];
  /** Rows that already failed one flush; they are dropped (and counted as lost) if the retry fails too. */
  private retried = new WeakSet<object>();
  private timer: NodeJS.Timeout | null = null;
  private listeners: Array<(e: RequestLogEntry) => void> = [];
  private insertReq;
  private insertEvt;
  private usageUpd;

  constructor(private readonly db: DB, private readonly quiet = false, private readonly flushMs = 1000) {
    this.insertReq = db.prepare(
      `INSERT INTO request_logs(ts, api_key_id, endpoint, requested_model, resolved_model, provider_id, provider_key_id, status_code, success, stream,
        prompt_tokens, completion_tokens, tokens_estimated, latency_ms, ttfb_ms, retries, fallbacks, cost, error, client_ip, combo_id)
       VALUES (@ts, @apiKeyId, @endpoint, @requestedModel, @resolvedModel, @providerId, @providerKeyId, @statusCode, @success, @stream,
        @promptTokens, @completionTokens, @tokensEstimated, @latencyMs, @ttfbMs, @retries, @fallbacks, @cost, @error, @clientIp, @comboId)`
    );
    this.insertEvt = db.prepare('INSERT INTO events(ts, level, category, message, meta) VALUES (?, ?, ?, ?, ?)');
    this.usageUpd = db.prepare(
      'UPDATE api_keys SET requests_total = requests_total + ?, tokens_total = tokens_total + ?, cost_total = cost_total + ?, last_used_at = MAX(COALESCE(last_used_at,0), ?) WHERE id = ?'
    );
  }

  start() {
    if (!this.timer) {
      this.timer = setInterval(() => this.flush(), this.flushMs);
      this.timer.unref();
    }
  }

  onRequest(fn: (e: RequestLogEntry) => void) {
    this.listeners.push(fn);
  }

  request(entry: RequestLogEntry) {
    if (entry.error) entry.error = redact(entry.error).slice(0, 1000);
    this.requests.push(entry);
    for (const l of this.listeners) l(entry);
    if (this.requests.length >= 200) this.flush();
  }

  event(level: EventLevel, category: string, message: string, meta?: Record<string, unknown>) {
    const safeMsg = redact(message).slice(0, 2000);
    const metaStr = meta ? redact(JSON.stringify(meta)).slice(0, 4000) : null;
    this.events.push({ ts: Date.now(), level, category, message: safeMsg, meta: metaStr });
    if (!this.quiet && level !== 'debug') {
      const line = `[${new Date().toISOString()}] ${level.toUpperCase()} [${category}] ${safeMsg}`;
      if (level === 'error') console.error(line);
      else console.log(line);
    }
    if (this.events.length >= 200) this.flush();
  }

  flush() {
    if (!this.requests.length && !this.events.length) return;
    const reqs = this.requests;
    const evts = this.events;
    this.requests = [];
    this.events = [];
    try {
      this.db.transaction(() => {
        const usage = new Map<number, { r: number; t: number; c: number; last: number }>();
        for (const r of reqs) {
          this.insertReq.run({
            ...r,
            comboId: r.comboId ?? null,
            success: r.success ? 1 : 0,
            stream: r.stream ? 1 : 0,
            tokensEstimated: r.tokensEstimated ? 1 : 0
          });
          if (r.apiKeyId) {
            const u = usage.get(r.apiKeyId) ?? { r: 0, t: 0, c: 0, last: 0 };
            u.r++;
            u.t += r.promptTokens + r.completionTokens;
            u.c += r.cost;
            u.last = Math.max(u.last, r.ts);
            usage.set(r.apiKeyId, u);
          }
        }
        for (const [id, u] of usage) this.usageUpd.run(u.r, u.t, u.c, u.last, id);
        for (const e of evts) this.insertEvt.run(e.ts, e.level, e.category, e.message, e.meta);
      })();
    } catch (err) {
      if (!this.quiet) console.error('[logging] flush failed', err);
      // put the batch back at the front (one retry per row), keep the queues bounded (drop oldest)
      let lost = 0;
      const keepReqs = reqs.filter((r) => !this.retried.has(r));
      const keepEvts = evts.filter((e) => !this.retried.has(e));
      lost += reqs.length - keepReqs.length + evts.length - keepEvts.length;
      for (const r of keepReqs) this.retried.add(r);
      for (const e of keepEvts) this.retried.add(e);
      this.requests = keepReqs.concat(this.requests);
      this.events = keepEvts.concat(this.events);
      if (this.requests.length > MAX_QUEUED_ROWS) lost += this.requests.splice(0, this.requests.length - MAX_QUEUED_ROWS).length;
      if (this.events.length >= MAX_QUEUED_ROWS) lost += this.events.splice(0, this.events.length - MAX_QUEUED_ROWS + 1).length;
      const requeued = keepReqs.length + keepEvts.length;
      const message = `Log flush failed; ${requeued} rows requeued, ${lost} rows lost`;
      // pushed directly (not via event()) so a failing flush never re-enters flush()
      this.events.push({ ts: Date.now(), level: 'error', category: 'logging', message, meta: JSON.stringify({ lostRows: lost, requeuedRows: requeued }) });
      if (!this.quiet) console.error(`[${new Date().toISOString()}] ERROR [logging] ${message}`);
    }
  }

  /** Delete old rows according to retention settings (request logs, combo runs and model tests share the log retention). */
  prune(logDays: number, eventDays: number) {
    const now = Date.now();
    const cut = now - logDays * 86_400_000;
    const a = this.db.prepare('DELETE FROM request_logs WHERE ts < ?').run(cut).changes;
    const b = this.db.prepare('DELETE FROM events WHERE ts < ?').run(now - eventDays * 86_400_000).changes;
    const c = this.db.prepare('DELETE FROM combo_runs WHERE ts < ?').run(cut).changes;
    const d = this.db.prepare('DELETE FROM model_tests WHERE ts < ?').run(cut).changes;
    return { requests: a, events: b, comboRuns: c, modelTests: d };
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.flush();
  }
}
