import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { addModel, addProvider, chat, createKey, createTestApp, parseSse, type TestApp } from '../helpers/testApp.js';

describe('gateway: basic OpenAI-compatible API', () => {
  let t: TestApp;
  let up: MockUpstream;
  let key: string;

  beforeAll(async () => {
    up = await startMockUpstream('A');
    t = await createTestApp();
    const pid = await addProvider(t, 'prov-a', `${up.url}/v1`, ['sk-upstream-a-111111']);
    await addModel(t, pid, 'gpt-mock', { caps: { streaming: true, tools: true } });
    await addModel(t, pid, 'embed-mock', { category: 'embedding' });
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t.close();
    await up.close();
  });

  it('rejects requests without or with invalid API key', async () => {
    const r1 = await fetch(`${t.baseUrl}/v1/models`);
    expect(r1.status).toBe(401);
    const j = await r1.json();
    expect(j.error.code).toBe('missing_api_key');
    const r2 = await chat(t, 'ar-invalid', { model: 'gpt-mock' });
    expect(r2.status).toBe(401);
    expect(r2.json.error.type).toBe('authentication_error');
  });

  it('CORS preflight allows third-party SDK headers (anthropic-version, x-stainless-*) for allowed origins only', async () => {
    t.ctx.settings.updateGeneral({ corsOrigins: ['https://app.example'] });
    try {
      const pre = await fetch(`${t.baseUrl}/v1/messages`, {
        method: 'OPTIONS',
        headers: { origin: 'https://app.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'anthropic-version' }
      });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe('https://app.example');
      expect(pre.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('anthropic-version');
      const noReq = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' } });
      expect(noReq.status).toBe(204);
      const list = (noReq.headers.get('access-control-allow-headers') ?? '').split(',').map((h) => h.trim());
      for (const h of ['authorization', 'content-type', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'openai-beta', 'x-stainless-lang', 'x-stainless-runtime-version']) expect(list).toContain(h);
      const bad = await fetch(`${t.baseUrl}/v1/messages`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'anthropic-version' }
      });
      expect(bad.status).toBe(403);
      expect(bad.headers.get('access-control-allow-origin')).toBeNull();
      expect(bad.headers.get('access-control-allow-headers')).toBeNull();
    } finally {
      t.ctx.settings.updateGeneral({ corsOrigins: [] });
    }
  });

  it('lists models (prefixed + bare)', async () => {
    const r = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    expect(r.status).toBe(200);
    const j = await r.json();
    const ids = j.data.map((m: any) => m.id);
    expect(ids).toContain('prov-a/gpt-mock');
    expect(ids).toContain('gpt-mock');
    const one = await fetch(`${t.baseUrl}/v1/models/prov-a/gpt-mock`, { headers: { authorization: `Bearer ${key}` } });
    expect(one.status).toBe(200);
  });

  it('retrieves a model whose id contains "%" (path is decoded once, not twice)', async () => {
    const pid = (await t.admin('GET', '/api/admin/providers')).json[0].id;
    const m = await addModel(t, pid, 'tier-100%');
    try {
      const auth = { authorization: `Bearer ${key}` };
      const one = await fetch(`${t.baseUrl}/v1/models/${encodeURIComponent('prov-a/tier-100%')}`, { headers: auth });
      expect(one.status).toBe(200);
      expect((await one.json()).id).toBe('prov-a/tier-100%');
      const bare = await fetch(`${t.baseUrl}/v1/models/tier-100%25`, { headers: auth });
      expect(bare.status).toBe(200);
      const missing = await fetch(`${t.baseUrl}/v1/models/nope%25zz`, { headers: auth });
      expect(missing.status).toBe(404);
    } finally {
      await t.admin('DELETE', `/api/admin/models/${m.id}`);
    }
  });

  it('health endpoint is public and reports provider health', async () => {
    const r = await fetch(`${t.baseUrl}/v1/health`);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.status).toBe('ok');
    expect(j.providers.total).toBe(1);
  });

  it('non-streaming chat completion works and hides upstream key', async () => {
    const r = await chat(t, key, { model: 'gpt-mock' });
    expect(r.status).toBe(200);
    expect(r.json.choices[0].message.content).toBe('hello from A');
    expect(r.headers.get('x-arshiarouter-provider')).toBe('prov-a');
    expect(r.text).not.toContain('sk-upstream');
    // upstream received the provider key, not the router key
    const last = up.requests.at(-1)!;
    expect(last.key).toBe('sk-upstream-a-111111');
    expect(last.body.model).toBe('gpt-mock');
  });

  it('streaming chat completion passes SSE chunks through', async () => {
    const r = await chat(t, key, { model: 'prov-a/gpt-mock', stream: true });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const events = parseSse(r.text);
    expect(events.at(-1)).toBe('[DONE]');
    const text = events.filter((e) => e !== '[DONE]').map((e) => e.choices?.[0]?.delta?.content ?? '').join('');
    expect(text).toBe('hello from A');
    // include_usage injected
    expect(up.requests.at(-1)!.body.stream_options).toEqual({ include_usage: true });
  });

  it('records request logs with usage metadata only', async () => {
    t.ctx.logs.flush();
    const res = await t.admin('GET', '/api/admin/requests?pageSize=50');
    expect(res.status).toBe(200);
    const okRows = res.json.items.filter((i: any) => i.success);
    expect(okRows.length).toBeGreaterThanOrEqual(2);
    const streamed = okRows.find((i: any) => i.stream);
    expect(streamed.promptTokens).toBe(5);
    expect(streamed.completionTokens).toBe(3);
    expect(streamed.provider).toBe('prov-a');
    // prompt content is never stored
    const raw = JSON.stringify(t.ctx.db.prepare('SELECT * FROM request_logs').all());
    expect(raw).not.toContain('"hi"');
  });

  it('embeddings endpoint works', async () => {
    const r = await fetch(`${t.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'embed-mock', input: 'hello' })
    });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.data[0].embedding).toHaveLength(3);
  });

  it('audio speech returns binary and transcription rewrites multipart model field', async () => {
    const s = await fetch(`${t.baseUrl}/v1/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'prov-a/tts-1', input: 'hi', voice: 'alloy' })
    });
    expect(s.status).toBe(200);
    expect(s.headers.get('content-type')).toBe('audio/mpeg');
    expect(Buffer.from(await s.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4]));

    const fd = new FormData();
    fd.append('model', 'prov-a/whisper-1');
    fd.append('file', new Blob([Buffer.from('fakeaudio')], { type: 'audio/wav' }), 'a.wav');
    const tr = await fetch(`${t.baseUrl}/v1/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd });
    expect(tr.status).toBe(200);
    const j = await tr.json();
    expect(j.text).toBe('transcribed by whisper-1');
  });

  it('returns 404 model_not_found for unknown models (routing "reject") and 400 for invalid bodies', async () => {
    t.ctx.settings.updateRouter({ unknownModelRouting: 'reject' });
    const r = await chat(t, key, { model: 'does-not-exist' });
    t.ctx.settings.updateRouter({ unknownModelRouting: 'all' });
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('model_not_found');
    const bad = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{bad' });
    expect(bad.status).toBe(400);
    const noMsg = await chat(t, key, { model: 'gpt-mock', messages: [] });
    expect(noMsg.status).toBe(400);
  });

  it('passes upstream client errors (400) through without failover', async () => {
    up.modes.set('default', 'fail400');
    const before = up.requests.length;
    const r = await chat(t, key, { model: 'gpt-mock' });
    up.modes.set('default', 'ok');
    expect(r.status).toBe(400);
    expect(r.json.error.message).toContain('context_length');
    expect(up.requests.length - before).toBe(1);
  });

  it('skips models whose capabilities do not match (tools=false)', async () => {
    const pid = (await t.admin('GET', '/api/admin/providers')).json[0].id;
    await addModel(t, pid, 'no-tools-model', { caps: { tools: false } });
    const r = await chat(t, key, { model: 'no-tools-model', tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }] });
    expect(r.status).toBe(503);
    expect(r.json.error.message).toContain('Tools');
  });
});

describe('gateway: failover, retries and circuit breaker', () => {
  let t: TestApp;
  let a: MockUpstream;
  let b: MockUpstream;
  let key: string;
  let pa: number;
  let pb: number;

  beforeEach(async () => {
    a = await startMockUpstream('A');
    b = await startMockUpstream('B');
    t = await createTestApp();
    pa = await addProvider(t, 'a', `${a.url}/v1`, ['ka1'], { priority: 1 });
    pb = await addProvider(t, 'b', `${b.url}/v1`, ['kb1'], { priority: 2 });
    await addModel(t, pa, 'shared-model');
    await addModel(t, pb, 'shared-model');
    key = (await createKey(t)).secret;
  });
  afterEach(async () => {
    await t.close();
    await a.close();
    await b.close();
  });

  it('uses priority order when healthy', async () => {
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.json.choices[0].message.content).toBe('hello from A');
  });

  it('fails over to next provider on 5xx after retrying', async () => {
    t.ctx.settings.updateRouter({ maxRetriesPerCandidate: 1 });
    a.modes.set('default', 'fail500');
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.status).toBe(200);
    expect(r.json.choices[0].message.content).toBe('hello from B');
    expect(a.requests.filter((x) => x.path === '/v1/chat/completions').length).toBe(2); // 1 try + 1 retry
    t.ctx.logs.flush();
    const row = t.ctx.db.prepare('SELECT * FROM request_logs ORDER BY id DESC LIMIT 1').get() as any;
    expect(row.retries).toBe(1);
    expect(row.fallbacks).toBe(1);
    expect(row.success).toBe(1);
  });

  it('fails over on 429 without retrying the same key and puts it on cool-down', async () => {
    a.modes.set('default', 'fail429');
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.json.choices[0].message.content).toBe('hello from B');
    expect(a.requests.length).toBe(1);
    // second request skips A entirely (cool-down)
    const r2 = await chat(t, key, { model: 'shared-model' });
    expect(r2.json.choices[0].message.content).toBe('hello from B');
    expect(a.requests.length).toBe(1);
  });

  it('fails over between multiple keys of the same provider on auth errors', async () => {
    await t.admin('POST', `/api/admin/providers/${pa}/keys`, { label: 'ka2', key: 'ka2', priority: 200 });
    a.modes.set('ka1', 'fail401');
    const r = await chat(t, key, { model: 'a/shared-model' });
    expect(r.status).toBe(200);
    expect(a.requests.map((x) => x.key)).toEqual(['ka1', 'ka2']);
    const prov = (await t.admin('GET', `/api/admin/providers/${pa}`)).json;
    const k1 = prov.keys.find((k: any) => k.label === 'ka1');
    expect(k1.circuit.state).toBe('open');
    expect(k1.lastError).toContain('401');
  });

  it('pinned provider/model never fails over to another provider', async () => {
    a.modes.set('default', 'fail500');
    const r = await chat(t, key, { model: 'a/shared-model' });
    expect(r.status).toBe(500);
    expect(r.json.error.code).toBe('all_providers_failed');
    expect(b.requests.length).toBe(0);
  });

  it('opens the circuit after threshold and recovers via half-open probe', async () => {
    t.ctx.settings.updateRouter({ circuitFailureThreshold: 2, circuitOpenMs: 1000, maxRetriesPerCandidate: 0 });
    a.modes.set('default', 'fail500');
    await chat(t, key, { model: 'shared-model' });
    await chat(t, key, { model: 'shared-model' });
    const state = (await t.admin('GET', '/api/admin/router/state')).json.items.find((i: any) => i.provider === 'a');
    expect(state.circuit.state).toBe('open');
    const before = a.requests.length;
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.json.choices[0].message.content).toBe('hello from B');
    expect(a.requests.length).toBe(before); // A skipped while open
    a.modes.set('default', 'ok');
    await new Promise((res) => setTimeout(res, 1100));
    const r2 = await chat(t, key, { model: 'shared-model' });
    expect(r2.json.choices[0].message.content).toBe('hello from A'); // half-open probe succeeds
    const s2 = (await t.admin('GET', '/api/admin/router/state')).json.items.find((i: any) => i.provider === 'a');
    expect(s2.circuit.state).toBe('closed');
  });

  it('times out hanging upstreams and fails over', async () => {
    t.ctx.settings.updateRouter({ requestTimeoutMs: 1000, maxRetriesPerCandidate: 0 });
    a.modes.set('default', 'hang');
    const started = Date.now();
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.json.choices[0].message.content).toBe('hello from B');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('fails over a stream before the first byte, and reports mid-stream breaks', async () => {
    t.ctx.settings.updateRouter({ maxRetriesPerCandidate: 0 });
    a.modes.set('default', 'fail500');
    const r = await chat(t, key, { model: 'shared-model', stream: true });
    const text = parseSse(r.text).filter((e) => e !== '[DONE]').map((e) => e.choices?.[0]?.delta?.content ?? '').join('');
    expect(text).toBe('hello from B');

    a.modes.set('default', 'streamBreak');
    const r2 = await chat(t, key, { model: 'a/shared-model', stream: true });
    expect(r2.status).toBe(200);
    expect(r2.text).toContain('stream_interrupted');
    t.ctx.logs.flush();
    const row = t.ctx.db.prepare('SELECT * FROM request_logs ORDER BY id DESC LIMIT 1').get() as any;
    expect(row.success).toBe(0);
  });

  it('quota errors cool the key down and fail over', async () => {
    a.modes.set('default', 'quota');
    const r = await chat(t, key, { model: 'shared-model' });
    expect(r.json.choices[0].message.content).toBe('hello from B');
    const prov = (await t.admin('GET', `/api/admin/providers/${pa}`)).json;
    expect(prov.keys[0].cooldownUntil).toBeGreaterThan(Date.now() + 60_000);
  });

  it('round robin spreads load across equal candidates', async () => {
    t.ctx.settings.updateRouter({ strategy: 'round_robin' });
    const seen = new Set<string>();
    for (let i = 0; i < 4; i++) seen.add((await chat(t, key, { model: 'shared-model' })).json.choices[0].message.content);
    expect(seen).toEqual(new Set(['hello from A', 'hello from B']));
  });

  it('alias resolves to ordered targets and model fallback chain works', async () => {
    await t.admin('POST', '/api/admin/aliases', { name: 'gpt-6', targets: ['b/shared-model'] });
    const r = await chat(t, key, { model: 'gpt-6' });
    expect(r.json.choices[0].message.content).toBe('hello from B');

    const m = await addModel(t, pa, 'primary-only');
    await t.admin('PUT', `/api/admin/models/${m.id}`, { fallbackModel: 'b/shared-model' });
    a.modes.set('default', 'fail500');
    const r2 = await chat(t, key, { model: 'primary-only' });
    expect(r2.json.choices[0].message.content).toBe('hello from B');
  });

  it('route preview explains the plan without sending requests', async () => {
    const res = await t.admin('POST', '/api/admin/router/preview', { model: 'shared-model' });
    expect(res.status).toBe(200);
    expect(res.json.steps[0].candidates.map((c: any) => c.provider)).toEqual(['a', 'b']);
    expect(a.requests.length + b.requests.length).toBe(0);
  });

  it('handles concurrent requests', async () => {
    t.ctx.settings.updateRouter({ strategy: 'round_robin' });
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => chat(t, key, { model: 'shared-model', stream: i % 2 === 0 })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(t.ctx.engine.inflightCount).toBe(0);
    t.ctx.logs.flush();
    const n = (t.ctx.db.prepare('SELECT COUNT(*) c FROM request_logs WHERE success = 1').get() as any).c;
    expect(n).toBe(40);
  });
});
