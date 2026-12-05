import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../server/src/db/database.js';
import type { DB } from '../../server/src/db/database.js';
import { LogService } from '../../server/src/services/logging.js';
import type { RequestLogEntry } from '../../server/src/types.js';

function entry(apiKeyId: number | null, ts = Date.now()): RequestLogEntry {
  return {
    ts, apiKeyId, endpoint: '/v1/chat/completions', requestedModel: 'm', resolvedModel: 'm', providerId: null, providerKeyId: null,
    statusCode: 200, success: true, stream: false, promptTokens: 3, completionTokens: 4, tokensEstimated: false, latencyMs: 10,
    ttfbMs: null, retries: 0, fallbacks: 0, cost: 0.5, error: null, clientIp: null
  };
}

async function setup() {
  const db = await openDatabase(':memory:');
  db.prepare("INSERT INTO api_keys(name, prefix, key_hash, created_at) VALUES ('k', 'ar-', 'hash-1', 0)").run();
  const keyId = (db.prepare('SELECT id FROM api_keys').get() as any).id as number;
  const log = new LogService(db, true, 60_000);
  return { db, log, keyId };
}

const count = (db: DB, sql: string) => (db.prepare(sql).get() as any).c as number;

describe('LogService.flush on database errors', () => {
  afterEach(() => vi.restoreAllMocks());

  it('requeues the batch when the transaction throws once and writes it on the next flush (counters applied once)', async () => {
    const { db, log, keyId } = await setup();
    log.request(entry(keyId));
    log.request(entry(keyId));
    log.event('info', 'test', 'hello');
    const real = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce((() => () => {
      throw new Error('database is locked');
    }) as any);
    log.flush();
    expect(count(db, 'SELECT COUNT(*) c FROM request_logs')).toBe(0);
    spy.mockImplementation(real as any);
    log.flush();
    expect(count(db, 'SELECT COUNT(*) c FROM request_logs')).toBe(2);
    expect(count(db, "SELECT COUNT(*) c FROM events WHERE category = 'test'")).toBe(1);
    const k = db.prepare('SELECT requests_total r, tokens_total t, cost_total c FROM api_keys WHERE id = ?').get(keyId) as any;
    expect(k.r).toBe(2);
    expect(k.t).toBe(14);
    expect(k.c).toBeCloseTo(1);
    const err = db.prepare("SELECT level, meta FROM events WHERE category = 'logging'").all() as any[];
    expect(err).toHaveLength(1);
    expect(err[0].level).toBe('error');
    expect(JSON.parse(err[0].meta).lostRows).toBe(0);
    // nothing left over: a further flush writes nothing new
    log.flush();
    expect(count(db, 'SELECT COUNT(*) c FROM request_logs')).toBe(2);
    expect((db.prepare('SELECT requests_total r FROM api_keys WHERE id = ?').get(keyId) as any).r).toBe(2);
    db.close();
  });

  it('retries a batch at most once and reports the lost rows', async () => {
    const { db, log, keyId } = await setup();
    log.request(entry(keyId));
    const real = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction').mockImplementation((() => () => {
      throw new Error('disk I/O error');
    }) as any);
    log.flush();
    log.flush();
    spy.mockImplementation(real as any);
    log.flush();
    expect(count(db, 'SELECT COUNT(*) c FROM request_logs')).toBe(0);
    const err = db.prepare("SELECT level, meta FROM events WHERE category = 'logging' ORDER BY id").all() as any[];
    expect(err.map((e) => e.level)).toEqual(['error', 'error']);
    expect(err.map((e) => JSON.parse(e.meta).lostRows)).toEqual([0, 1]);
    db.close();
  });

  it('caps the requeued backlog at 5000 rows while the database keeps failing', async () => {
    const { db, log } = await setup();
    vi.spyOn(db, 'transaction').mockImplementation((() => () => {
      throw new Error('database is locked');
    }) as any);
    for (let i = 0; i < 6000; i++) log.request(entry(null));
    log.flush();
    expect((log as any).requests.length).toBeLessThanOrEqual(5000);
    expect((log as any).events.length).toBeLessThanOrEqual(5000);
    db.close();
  });
});
