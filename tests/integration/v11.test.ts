import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { addProvider, chat, createKey, createTestApp, parseSse, type TestApp } from '../helpers/testApp.js';
import { sanitizeError } from '../../server/src/services/modeltest.js';

/**
 * v1.1 features (spec §14): providers → model fetch → real model tests → combos (failover, retries, timeout, policies,
 * streaming) → gateway endpoints → per-key usage → logs → retention → restart persistence.
 */
describe('v1.1: model testing, combos, gateway, usage, retention, restart', () => {
  let t: TestApp;
  let up: MockUpstream;
  let A: number;
  let B: number;
  let key: { id: number; secret: string };
  const models = async () => (await t.admin('GET', '/api/admin/models')).json as any[];
  const modelId = async (prov: number, id: string) => (await models()).find((m) => m.providerId === prov && m.upstreamId === id).id as number;

  beforeAll(async () => {
    up = await startMockUpstream('up');
    t = await createTestApp();
    A = await addProvider(t, 'A', `${up.url}/v1`, ['ka']);
    B = await addProvider(t, 'B', `${up.url}/v1`, ['kb']);
    key = await createKey(t);
  });
  afterAll(async () => {
    await t?.close();
    await up?.close();
  });

  it('1-3: adds providers, tests the real connection and fetches models only from the provider', async () => {
    const test = await t.admin('POST', `/api/admin/providers/${A}/test`, {});
    expect(test.json.ok).toBe(true);
    expect(test.json.results[0].modelCount).toBe(3);
    for (const p of [A, B]) {
      const r = await t.admin('POST', `/api/admin/providers/${p}/sync-models`, {});
      expect(r.status).toBe(200);
      expect(r.json.added).toBe(3);
    }
    const ms = await models();
    expect(ms.filter((m) => m.providerId === A).map((m) => m.upstreamId).sort()).toEqual(['embed-mock', 'gpt-mock', 'shared-model']);
    expect(ms.every((m) => m.source === 'auto' && m.testStatus === null)).toBe(true);
  });

  it('refresh reports and optionally removes models the provider stopped listing (manual models are kept)', async () => {
    await t.admin('POST', '/api/admin/models', { providerId: A, upstreamId: 'manual-one' });
    up.models = ['gpt-mock', 'embed-mock'];
    const r1 = await t.admin('POST', `/api/admin/providers/${A}/sync-models`, {});
    expect(r1.json.missing).toBe(1);
    const r2 = await t.admin('POST', `/api/admin/providers/${A}/sync-models`, { pruneMissing: true });
    expect(r2.json.removed).toBe(1);
    const left = (await models()).filter((m) => m.providerId === A).map((m) => m.upstreamId).sort();
    expect(left).toEqual(['embed-mock', 'gpt-mock', 'manual-one']);
    up.models = ['gpt-mock', 'shared-model', 'embed-mock'];
    await t.admin('POST', `/api/admin/providers/${A}/sync-models`, {});
  });

  it('4: tests a model with a real upstream request and persists result + access status', async () => {
    const id = await modelId(A, 'gpt-mock');
    const before = up.requests.length;
    const r = await t.admin('POST', `/api/admin/models/${id}/test`, { prompt: 'ping' });
    expect(up.requests.length).toBe(before + 1);
    expect(up.requests.at(-1)!.path).toBe('/v1/chat/completions');
    expect(up.requests.at(-1)!.body.messages[0].content).toBe('ping');
    expect(r.json).toMatchObject({ success: true, valid: true, httpStatus: 200, responseModel: 'gpt-mock', promptTokens: 5, completionTokens: 3, output: 'hello from up' });
    expect(r.json.latencyMs).toBeGreaterThanOrEqual(0);
    const m = (await models()).find((x) => x.id === id);
    expect(m.testStatus).toBe('ok');
    expect(m.testAt).toBeGreaterThan(0);

    // streaming test
    const s = await t.admin('POST', `/api/admin/models/${id}/test`, { mode: 'stream' });
    expect(s.json).toMatchObject({ success: true, valid: true, mode: 'stream', output: 'hello from up', promptTokens: 5, completionTokens: 3 });

    // embeddings
    const e = await t.admin('POST', `/api/admin/models/${await modelId(A, 'embed-mock')}/test`, {});
    expect(e.json).toMatchObject({ success: true, valid: true, mode: 'embeddings', output: 'embedding: 3 dims' });
  });

  it('4b: failed model tests show HTTP status and a sanitized API error body', async () => {
    up.modes.set('kb', 'fail401');
    const id = await modelId(B, 'gpt-mock');
    const r = await t.admin('POST', `/api/admin/models/${id}/test`, {});
    expect(r.json).toMatchObject({ success: false, valid: false, httpStatus: 401 });
    expect(r.json.error).toContain('invalid api key');
    expect((await models()).find((x) => x.id === id).testStatus).toBe('error');
    up.modes.set('kb', 'badJson');
    const bad = await t.admin('POST', `/api/admin/models/${id}/test`, {});
    expect(bad.json.success).toBe(false);
    expect(bad.json.error).toMatch(/not valid JSON/);
    up.modes.delete('kb');
    expect(sanitizeError('HTTP 401: key sk-abcdef1234567890 is wrong; Bearer abcdefghijkl', 'sk-abcdef1234567890')).not.toMatch(/abcdef1234567890|abcdefghijkl/);
    expect(sanitizeError('secret=hunter2-value-xyz', 'hunter2-value-xyz')).not.toContain('hunter2');
  });

  it('4c: batch tests a provider and filters the persisted history', async () => {
    const b = await t.admin('POST', '/api/admin/model-tests/batch', { providerId: B });
    expect(b.status).toBe(200);
    expect(b.json.results).toHaveLength(3);
    expect(b.json.results.every((r: any) => r.success && r.valid)).toBe(true);
    const h = await t.admin('GET', `/api/admin/model-tests?batchId=${b.json.batchId}`);
    expect(h.json.total).toBe(3);
    const failed = await t.admin('GET', '/api/admin/model-tests?status=failed');
    expect(failed.json.total).toBe(2);
    const byProv = await t.admin('GET', `/api/admin/model-tests?providerId=${A}`);
    expect(byProv.json.items.every((i: any) => i.providerId === A)).toBe(true);
    const search = await t.admin('GET', '/api/admin/model-tests?search=embed');
    expect(search.json.items.every((i: any) => i.upstreamModel.includes('embed'))).toBe(true);
  });

  it('5: creates a combo, lists it in /v1/models and executes it via /v1/chat/completions', async () => {
    const bad = await t.admin('POST', '/api/admin/combos', { name: 'has space', models: ['A/gpt-mock'] });
    expect(bad.status).toBe(400);
    const c = await t.admin('POST', '/api/admin/combos', { name: 'smart', models: ['A/gpt-mock', 'B/gpt-mock'], retries: 0 });
    expect(c.status).toBe(200);
    expect(c.json.targets.map((x: any) => x.resolved)).toEqual([true, true]);
    const dup = await t.admin('POST', '/api/admin/combos', { name: 'smart', models: ['A/gpt-mock'] });
    expect(dup.status).toBe(409);

    const list = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key.secret}` } }).then((r) => r.json());
    const entry = list.data.find((m: any) => m.id === 'smart');
    expect(entry).toMatchObject({ owned_by: 'arshiarouter-combo', combo: true, models: ['A/gpt-mock', 'B/gpt-mock'] });

    const r = await chat(t, key.secret, { model: 'smart' });
    expect(r.status).toBe(200);
    expect(r.headers.get('x-arshiarouter-combo')).toBe('smart');
    expect(r.headers.get('x-arshiarouter-provider')).toBe('A');
    expect(r.json.choices[0].message.content).toBe('hello from up');
  });

  it('5b: an alias can be neither created with nor renamed to an existing combo name', async () => {
    expect((await t.admin('POST', '/api/admin/aliases', { name: 'smart', targets: ['B/gpt-mock'] })).status).toBe(409);
    const a = await t.admin('POST', '/api/admin/aliases', { name: 'tmp-alias', targets: ['B/gpt-mock'] });
    expect(a.status).toBe(200);
    try {
      const ren = await t.admin('PUT', `/api/admin/aliases/${a.json.id}`, { name: 'smart' });
      expect(ren.status).toBe(409);
      expect((await t.admin('GET', '/api/admin/aliases')).json.find((x: any) => x.id === a.json.id).name).toBe('tmp-alias');
    } finally {
      await t.admin('DELETE', `/api/admin/aliases/${a.json.id}`);
    }
  });

  it('6: combo fails over from the primary to the fallback and records the final model + trail', async () => {
    up.modes.set('ka', 'fail500');
    const r = await chat(t, key.secret, { model: 'smart' });
    expect(r.status).toBe(200);
    expect(r.headers.get('x-arshiarouter-provider')).toBe('B');
    t.ctx.logs.flush();
    const runs = await t.admin('GET', '/api/admin/combo-runs?status=success');
    const last = runs.json.items[0];
    expect(last).toMatchObject({ source: 'api', success: true, finalModel: 'B/gpt-mock', fallbacks: 1, attempts: 2 });
    expect(last.trail.map((x: any) => `${x.provider}:${x.status}`)).toEqual(['A:500', 'B:200']);
    up.modes.delete('ka');
    // the primary circuit may now be degraded; reset for the following tests
    await t.admin('POST', `/api/admin/providers/${A}/reset-circuit`, {});
  });

  it('6b: per-combo retries, timeout and failover policies', async () => {
    // retries: 2 retries on the primary before falling over
    const c = await t.admin('POST', '/api/admin/combos', { name: 'retry3', models: ['A/gpt-mock', 'B/gpt-mock'], retries: 2 });
    up.modes.set('ka', 'fail500');
    const r1 = await t.admin('POST', `/api/admin/combos/${c.json.id}/test`, {});
    expect(r1.json.ok).toBe(true);
    expect(r1.json.trail.filter((x: any) => x.provider === 'A').length).toBeGreaterThanOrEqual(1);
    expect(r1.json.finalModel).toBe('B/gpt-mock');
    await t.admin('POST', `/api/admin/providers/${A}/reset-circuit`, {});

    // failover "none": stays on the primary and fails
    const none = await t.admin('POST', '/api/admin/combos', { name: 'pinned', models: ['A/gpt-mock', 'B/gpt-mock'], retries: 1, failover: 'none' });
    const r2 = await t.admin('POST', `/api/admin/combos/${none.json.id}/test`, {});
    expect(r2.json.ok).toBe(false);
    expect(r2.json.trail.every((x: any) => x.provider === 'A')).toBe(true);
    expect(r2.json.trail.length).toBe(2);
    up.modes.delete('ka');
    await t.admin('POST', `/api/admin/providers/${A}/reset-circuit`, {});

    // client error: "default" stops, "any" moves to the next model
    up.modes.set('ka', 'fail400');
    const def = await chat(t, key.secret, { model: 'smart' });
    expect(def.status).toBe(400);
    await t.admin('POST', '/api/admin/combos', { name: 'any', models: ['A/gpt-mock', 'B/gpt-mock'], retries: 0, failover: 'any' });
    const any = await chat(t, key.secret, { model: 'any' });
    expect(any.status).toBe(200);
    expect(any.headers.get('x-arshiarouter-provider')).toBe('B');
    up.modes.delete('ka');

    // timeout: hanging primary is abandoned after the combo timeout
    up.modes.set('ka', 'hang');
    await t.admin('POST', '/api/admin/combos', { name: 'fast', models: ['A/gpt-mock', 'B/gpt-mock'], retries: 0, timeoutMs: 400 });
    const t0 = Date.now();
    const fast = await chat(t, key.secret, { model: 'fast' });
    expect(fast.status).toBe(200);
    expect(fast.headers.get('x-arshiarouter-provider')).toBe('B');
    expect(Date.now() - t0).toBeLessThan(5000);
    up.modes.delete('ka');
    await t.admin('POST', `/api/admin/providers/${A}/reset-circuit`, {});
  });

  it('6c: disabled combos are not callable; preview shows ordered steps', async () => {
    const all = (await t.admin('GET', '/api/admin/combos')).json as any[];
    const pinned = all.find((c) => c.name === 'pinned');
    expect(pinned.stats.runs).toBeGreaterThan(0);
    await t.admin('PUT', `/api/admin/combos/${pinned.id}`, { enabled: false });
    const r = await chat(t, key.secret, { model: 'pinned' });
    expect(r.status).toBe(404);
    const pv = await t.admin('POST', '/api/admin/router/preview', { model: 'smart' });
    expect(pv.json.combo.name).toBe('smart');
    expect(pv.json.steps.map((s: any) => s.comboIndex)).toEqual([0, 1]);
  });

  it('7-8: gateway endpoints: /health, /v1/health, embeddings and streaming through a combo', async () => {
    const h = await fetch(`${t.baseUrl}/health`).then((r) => r.json());
    expect(h.status).toBe('ok');
    const h2 = await fetch(`${t.baseUrl}/v1/health`).then((r) => r.json());
    expect(h2.status).toBe('ok');
    const emb = await fetch(`${t.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'A/embed-mock', input: 'x' })
    });
    expect(emb.status).toBe(200);
    expect((await emb.json()).data[0].embedding).toHaveLength(3);
    const s = await chat(t, key.secret, { model: 'smart', stream: true });
    expect(s.status).toBe(200);
    expect(s.headers.get('content-type')).toContain('text/event-stream');
    const events = parseSse(s.text);
    expect(events.at(-1)).toBe('[DONE]');
    expect(events.filter((e) => e !== '[DONE]').map((e: any) => e.choices?.[0]?.delta?.content ?? '').join('')).toBe('hello from up');
  });

  it('9-10: API key restrictions apply to combos and per-key usage is recorded', async () => {
    const limited = await createKey(t, { name: 'limited', allowedModels: ['B/*'] });
    const denied = await chat(t, limited.secret, { model: 'smart' });
    expect(denied.status).toBe(403);
    const ok = await chat(t, limited.secret, { model: 'B/gpt-mock' });
    expect(ok.status).toBe(200);
    const list = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${limited.secret}` } }).then((r) => r.json());
    expect(list.data.some((m: any) => m.id === 'smart')).toBe(false);
    t.ctx.logs.flush();
    const u = await t.admin('GET', `/api/admin/api-keys/${limited.id}/usage?range=24h`);
    // the rejected (403) request is logged without a key id, so it never counts against the key's quota
    expect(u.json.totals.requests).toBe(1);
    expect(u.json.totals.success).toBe(1);
    expect(u.json.totals.promptTokens).toBe(5);
    expect(u.json.today).toBe(1);
    const main = await t.admin('GET', `/api/admin/api-keys/${key.id}/usage?range=24h`);
    expect(main.json.totals.requests).toBeGreaterThan(5);
    const an = await t.admin('GET', '/api/admin/analytics?range=24h');
    expect(an.json.combos.find((c: any) => c.name === 'smart').requests).toBeGreaterThan(2);
    const scoped = await t.admin('GET', `/api/admin/analytics?range=24h&apiKeyId=${limited.id}`);
    expect(scoped.json.totals.requests).toBe(1);
  });

  it('11: logs carry provider/model/latency/status/tokens but never secrets', async () => {
    t.ctx.logs.flush();
    const rows = t.ctx.db.prepare('SELECT * FROM request_logs').all() as any[];
    const combo = rows.filter((r) => r.combo_id);
    expect(combo.length).toBeGreaterThan(3);
    const dump = JSON.stringify(rows) + JSON.stringify(t.ctx.db.prepare('SELECT * FROM combo_runs').all()) + JSON.stringify(t.ctx.db.prepare('SELECT * FROM model_tests').all());
    expect(dump).not.toContain(key.secret);
    expect(dump).not.toContain('Bearer');
    const reqs = await t.admin('GET', '/api/admin/requests?pageSize=5');
    expect(reqs.json.items[0]).toHaveProperty('latencyMs');
  });

  it('log retention is enforced by the maintenance job (requests, combo runs, model tests, events)', async () => {
    const old = Date.now() - 40 * 86_400_000;
    const db = t.ctx.db;
    db.prepare("INSERT INTO request_logs(ts, endpoint, status_code, success) VALUES (?, 'chat', 200, 1)").run(old);
    const comboId = (db.prepare('SELECT id FROM combos LIMIT 1').get() as any).id;
    db.prepare("INSERT INTO combo_runs(combo_id, ts, source, success, status_code) VALUES (?, ?, 'api', 1, 200)").run(comboId, old);
    db.prepare("INSERT INTO model_tests(ts, provider_name, upstream_model, mode, success) VALUES (?, 'A', 'x', 'chat', 1)").run(old);
    db.prepare("INSERT INTO events(ts, level, category, message) VALUES (?, 'info', 't', 'old')").run(old);
    const r = await t.admin('POST', '/api/admin/maintenance/prune', {});
    expect(r.json).toMatchObject({ ok: true, requests: 1, comboRuns: 1, modelTests: 1, events: 1 });
    // changing the retention setting triggers a prune when the job is running
    t.ctx.maintenance.start(3600_000);
    db.prepare("INSERT INTO request_logs(ts, endpoint, status_code, success) VALUES (?, 'chat', 200, 1)").run(Date.now() - 3 * 86_400_000);
    await t.admin('PUT', '/api/admin/settings', { logRetentionDays: 2 });
    expect((db.prepare('SELECT COUNT(*) c FROM request_logs WHERE ts < ?').get(Date.now() - 2 * 86_400_000) as any).c).toBe(0);
    t.ctx.maintenance.stop();
    await t.admin('PUT', '/api/admin/settings', { logRetentionDays: 30 });
  });

  it('13: combos, combo runs, model tests and model status survive a restart', async () => {
    const dir = t.dataDir;
    const combosBefore = (await t.admin('GET', '/api/admin/combos')).json.length;
    const testsBefore = (await t.admin('GET', '/api/admin/model-tests')).json.total;
    const runsBefore = (await t.admin('GET', '/api/admin/combo-runs')).json.total;
    await t.close({ keepData: true });
    t = await createTestApp({ dataDir: dir });
    expect((await t.admin('GET', '/api/admin/combos')).json.length).toBe(combosBefore);
    expect((await t.admin('GET', '/api/admin/model-tests')).json.total).toBe(testsBefore);
    expect((await t.admin('GET', '/api/admin/combo-runs')).json.total).toBe(runsBefore);
    expect((await models()).some((m) => m.testStatus === 'ok')).toBe(true);
    const r = await chat(t, key.secret, { model: 'smart' });
    expect(r.status).toBe(200);
    // backup round-trip carries combos
    const bk = await t.admin('POST', '/api/admin/backup/export', {});
    expect(bk.json.combos.some((c: any) => c.name === 'smart')).toBe(true);
  });
});

describe('v1.1 settings: streaming switch, default model, upstream error redaction', () => {
  let t: TestApp;
  let up: MockUpstream;
  let key: { id: number; secret: string };
  beforeAll(async () => {
    up = await startMockUpstream('s');
    t = await createTestApp();
    const p = await addProvider(t, 'S', `${up.url}/v1`, ['sk-test-secret-123456']);
    await t.admin('POST', `/api/admin/providers/${p}/sync-models`, {});
    key = await createKey(t);
  });
  afterAll(async () => {
    await t?.close();
    await up?.close();
  });

  it('rejects streaming when disabled and routes "default" to the configured default model', async () => {
    await t.admin('PUT', '/api/admin/router/settings', { streamingEnabled: false });
    const s = await chat(t, key.secret, { model: 'S/gpt-mock', stream: true });
    expect(s.status).toBe(400);
    expect(s.json.error.code).toBe('streaming_disabled');
    await t.admin('PUT', '/api/admin/router/settings', { streamingEnabled: true, defaultModel: 'S/gpt-mock' });
    const d = await chat(t, key.secret, { model: 'default' });
    expect(d.status).toBe(200);
    expect(d.headers.get('x-arshiarouter-model')).toBe('gpt-mock');
    const missing = await fetch(`${t.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] })
    });
    expect(missing.status).toBe(200);
  });

  it('redacts credential-looking strings in upstream errors forwarded to clients', async () => {
    up.modes.set('sk-test-secret-123456', 'echoKey');
    const r = await chat(t, key.secret, { model: 'S/gpt-mock' });
    expect(r.status).toBe(400);
    expect(r.text).toContain('Incorrect API key provided');
    expect(r.text).not.toContain('secret-123456');
    const id = (await t.admin('GET', '/api/admin/models')).json.find((m: any) => m.upstreamId === 'gpt-mock').id;
    const mt = await t.admin('POST', `/api/admin/models/${id}/test`, {});
    expect(mt.json.httpStatus).toBe(400);
    expect(mt.json.error).not.toContain('secret-123456');
    up.modes.delete('sk-test-secret-123456');
  });
});
