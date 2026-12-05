import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import OpenAI from 'openai';
import { acmeProvider, startAcmeMock, type AcmeMock } from '../helpers/acmeMock.js';
import { chat, createKey, createTestApp, parseSse, type TestApp } from '../helpers/testApp.js';

/**
 * v1.2 acceptance (spec v3): a brand-new, non-OpenAI API with a custom path + custom auth header is added purely through
 * the admin API, its models are fetched and one is added manually, and it is then used through ArshiaRouter's
 * OpenAI-compatible /v1 endpoint with an ar- key — exactly how Hermes Agent (base URL + key + model) talks to it.
 */
describe('v1.2: Custom Provider end to end', () => {
  let t: TestApp;
  let acme: AcmeMock;
  let P: number;
  let key: { id: number; secret: string };
  const NAME = 'آکمه Acme ✨';

  beforeAll(async () => {
    acme = await startAcmeMock();
    t = await createTestApp();
    key = await createKey(t);
  });
  afterAll(async () => {
    await t?.close();
    await acme?.close();
  });

  it('rejects invalid custom configs (bad template JSON, unknown placeholder, eval-like path, absolute path)', async () => {
    const base = acmeProvider(acme.url, 'bad');
    const bad1 = await t.admin('POST', '/api/admin/providers', { ...base, options: { ...base.options, custom: { ...base.options.custom, requestTemplate: '{"a": ' } } });
    expect(bad1.status).toBe(400);
    const bad2 = await t.admin('POST', '/api/admin/providers', { ...base, options: { ...base.options, custom: { ...base.options.custom, requestTemplate: '{"a":"{{evil}}"}' } } });
    expect(bad2.status).toBe(400);
    expect(JSON.stringify(bad2.json)).toContain('evil');
    const bad3 = await t.admin('POST', '/api/admin/providers', { ...base, options: { ...base.options, custom: { ...base.options.custom, response: { content: 'a.__proto__.b' } } } });
    expect(bad3.status).toBe(400);
    const bad4 = await t.admin('POST', '/api/admin/providers', { ...base, options: { ...base.options, paths: { chat: 'http://169.254.169.254/x' } } });
    expect(bad4.status).toBe(400);
    const bad5 = await t.admin('POST', '/api/admin/providers', { ...base, name: 'a/b' });
    expect(bad5.status).toBe(400);
  });

  it('tests a draft before saving (real request to the new API)', async () => {
    const d = acmeProvider(acme.url);
    const r = await t.admin('POST', '/api/admin/providers/test-draft', { adapter: d.adapter, baseUrl: d.baseUrl, apiKey: d.apiKey, headers: d.headers, options: d.options });
    expect(r.json.ok).toBe(true);
    expect(r.json.models).toEqual(['acme-small', 'acme-large']);
    const wrong = await t.admin('POST', '/api/admin/providers/test-draft', { adapter: d.adapter, baseUrl: d.baseUrl, apiKey: 'nope', headers: d.headers, options: d.options });
    expect(wrong.json.ok).toBe(false);
  });

  it('adds the provider with any name; secret-looking header values are encrypted and masked', async () => {
    const r = await t.admin('POST', '/api/admin/providers', acmeProvider(acme.url));
    expect(r.status).toBe(200);
    P = r.json.id;
    expect(r.json.name).toBe(NAME);
    expect(r.json.adapter).toBe('custom-http');
    const sig = r.json.headers.find((h: any) => h.name === 'X-Signature');
    expect(sig.secret).toBe(true);
    expect(sig.value).not.toContain('sig_9f8e');
    expect(r.json.headers.find((h: any) => h.name === 'X-Client').value).toBe('arshiarouter-test');
    const row = t.ctx.db.prepare('SELECT headers_enc, options FROM providers WHERE id = ?').get(P) as any;
    expect(row.headers_enc).not.toContain('sig_9f8e');
    expect(JSON.stringify(r.json)).not.toContain('acme-secret-123');
    const dup = await t.admin('POST', '/api/admin/providers', { ...acmeProvider(acme.url), name: NAME.toUpperCase() });
    expect(dup.status).toBe(409);
  });

  it('connection test + model fetch hit the custom path with the custom auth header', async () => {
    const test = await t.admin('POST', `/api/admin/providers/${P}/test`, {});
    expect(test.json.ok).toBe(true);
    expect(test.json.results[0].modelCount).toBe(2);
    const sync = await t.admin('POST', `/api/admin/providers/${P}/sync-models`, {});
    expect(sync.json.added).toBe(2);
    const manual = await t.admin('POST', '/api/admin/models', { providerId: P, upstreamId: 'acme-experimental' });
    expect(manual.status).toBe(200);
    const last = acme.requests.filter((x) => x.path === '/api/v2/catalog').pop()!;
    expect(last.headers['x-acme-token']).toBe('acme-secret-123');
    expect(last.headers['authorization']).toBeUndefined();
    expect(last.headers['x-client']).toBe('arshiarouter-test');
    const list = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key.secret}` } }).then((x) => x.json());
    const ids = list.data.map((m: any) => m.id);
    expect(ids).toEqual(expect.arrayContaining([`${NAME}/acme-small`, `${NAME}/acme-large`, `${NAME}/acme-experimental`]));
  });

  it('non-stream chat through /v1/chat/completions is translated to/from the custom shape', async () => {
    const r = await chat(t, key.secret, { model: `${NAME}/acme-large`, messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'سلام' }], max_tokens: 50, temperature: 0.3 });
    expect(r.status).toBe(200);
    expect(r.json.object).toBe('chat.completion');
    expect(r.json.choices[0].message.content).toBe('Hello from acme-large: سلام');
    expect(r.json.choices[0].finish_reason).toBe('stop');
    expect(r.json.usage).toEqual({ prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 });
    const up = acme.requests.filter((x) => x.path === '/api/v2/engines/acme-large/generate').pop()!;
    expect(up.body).toEqual({
      tenant: 'team-7',
      engine: 'acme-large',
      input: { conversation: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'سلام' }], prompt: 'سلام', note: 'system=be brief' },
      params: { max_len: 50, temp: 0.3 },
      live: false
    });
    // bare model id and bare provider name (-> default model) also route here
    const bare = await chat(t, key.secret, { model: 'acme-experimental' });
    expect(bare.json.choices[0].message.content).toContain('acme-experimental');
    const def = await chat(t, key.secret, { model: NAME });
    expect(def.json.choices[0].message.content).toContain('acme-small');
  });

  it('streaming (NDJSON upstream) becomes OpenAI SSE with usage and [DONE]', async () => {
    const r = await chat(t, key.secret, { model: `${NAME}/acme-small`, stream: true, messages: [{ role: 'user', content: 'hi' }] });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const events = parseSse(r.text);
    expect(events[events.length - 1]).toBe('[DONE]');
    const text = events.filter((e) => e !== '[DONE]').map((e) => e.choices?.[0]?.delta?.content ?? '').join('');
    expect(text).toBe('Hello from acme-small: hi');
    expect(events.find((e) => e !== '[DONE]' && e.usage)?.usage.completion_tokens).toBe(6);
    expect(events.some((e) => e !== '[DONE]' && e.choices?.[0]?.finish_reason === 'stop')).toBe(true);
  });

  it('SSE upstream streaming and non-streaming providers with synthesized SSE', async () => {
    const sse = acmeProvider(acme.url, 'acme-sse', 'sse');
    const r1 = await t.admin('POST', '/api/admin/providers', sse);
    expect(r1.status).toBe(200);
    const s = await chat(t, key.secret, { model: 'acme-sse/acme-small', stream: true });
    const ev = parseSse(s.text);
    expect(ev.filter((e) => e !== '[DONE]').map((e) => e.choices?.[0]?.delta?.content ?? '').join('')).toBe('Hello from acme-small: hi');
    expect(ev.some((e) => e !== '[DONE]' && e.choices?.[0]?.finish_reason === 'length')).toBe(true);
    const plain = acmeProvider(acme.url, 'acme-plain');
    (plain.options.custom as any).stream = { mode: 'none' };
    expect((await t.admin('POST', '/api/admin/providers', plain)).status).toBe(200);
    const s2 = await chat(t, key.secret, { model: 'acme-plain/acme-small', stream: true });
    expect(s2.headers.get('content-type')).toContain('text/event-stream');
    const ev2 = parseSse(s2.text);
    expect(ev2[ev2.length - 1]).toBe('[DONE]');
    expect(ev2[0].choices[0].delta.content).toBe('Hello from acme-small: hi');
    const up = acme.requests.filter((x) => x.path.endsWith('/generate')).pop()!;
    expect(up.body.live).toBe(false);
  });

  it('works with the official openai SDK (what OpenAI-compatible agents like Hermes Agent use)', async () => {
    const client = new OpenAI({ baseURL: `${t.baseUrl}/v1`, apiKey: key.secret });
    const res = await client.chat.completions.create({ model: `${NAME}/acme-small`, messages: [{ role: 'user', content: 'sdk' }] });
    expect(res.choices[0].message.content).toBe('Hello from acme-small: sdk');
    const stream = await client.chat.completions.create({ model: `${NAME}/acme-small`, messages: [{ role: 'user', content: 'sdk2' }], stream: true });
    let out = '';
    for await (const c of stream) out += c.choices[0]?.delta?.content ?? '';
    expect(out).toBe('Hello from acme-small: sdk2');
    const models = await client.models.list();
    expect(models.data.map((m) => m.id)).toContain(`${NAME}/acme-small`);
  });

  it('model testing, provider test message, combos, analytics and logs include the custom provider', async () => {
    const ms = (await t.admin('GET', '/api/admin/models')).json as any[];
    const small = ms.find((m) => m.providerId === P && m.upstreamId === 'acme-small');
    const mt = await t.admin('POST', `/api/admin/models/${small.id}/test`, { mode: 'stream' });
    expect(mt.json.valid).toBe(true);
    const mt2 = await t.admin('POST', `/api/admin/models/${small.id}/test`, { mode: 'chat' });
    expect(mt2.json.valid).toBe(true);
    const tm = await t.admin('POST', `/api/admin/providers/${P}/test-message`, { prompt: 'ping' });
    expect(tm.json.valid).toBe(true);
    expect(tm.json.output).toContain('acme-small');
    // combo: broken engine first, custom provider model second
    await t.admin('POST', '/api/admin/models', { providerId: P, upstreamId: 'acme-broken' });
    const combo = await t.admin('POST', '/api/admin/combos', { name: 'acme-combo', models: [`${NAME}/acme-broken`, `${NAME}/acme-large`], retries: 0 });
    expect(combo.status).toBe(200);
    const c = await chat(t, key.secret, { model: 'acme-combo' });
    expect(c.status).toBe(200);
    expect(c.json.choices[0].message.content).toContain('acme-large');
    t.ctx.logs.flush();
    const reqs = await t.admin('GET', `/api/admin/requests?providerId=${P}&pageSize=100`);
    expect(reqs.json.total ?? reqs.json.items?.length ?? reqs.json.rows?.length).toBeGreaterThan(3);
    const an = await t.admin('GET', '/api/admin/analytics?range=24h');
    expect(JSON.stringify(an.json.providers)).toContain(NAME);
  });

  it('editing keeps masked secret headers; disable/enable works', async () => {
    const cur = (await t.admin('GET', `/api/admin/providers/${P}`)).json;
    const headers = Object.fromEntries(cur.headers.map((h: any) => [h.name, h.value]));
    const upd = await t.admin('PUT', `/api/admin/providers/${P}`, { headers, options: { ...cur.options, extraBody: { tenant: 'team-8' } } });
    expect(upd.status).toBe(200);
    expect(t.ctx.store.getProvider(P)!.headers['X-Signature']).toBe('sig_9f8e7d6c5b4a39281706f5e4d3c2b1a0');
    await chat(t, key.secret, { model: `${NAME}/acme-small` });
    expect(acme.requests.filter((x) => x.path.endsWith('/acme-small/generate')).pop()!.body.tenant).toBe('team-8');
    expect(acme.requests.filter((x) => x.path.endsWith('/acme-small/generate')).pop()!.headers['x-signature']).toBe('sig_9f8e7d6c5b4a39281706f5e4d3c2b1a0');
    await t.admin('PUT', `/api/admin/providers/${P}`, { enabled: false });
    const off = await chat(t, key.secret, { model: `${NAME}/acme-small` });
    expect(off.status).not.toBe(200);
    await t.admin('PUT', `/api/admin/providers/${P}`, { enabled: true });
  });

  it('key in a query parameter + custom chat path for an OpenAI-compatible provider', async () => {
    const r = await t.admin('POST', '/api/admin/providers', {
      name: 'compat q', adapter: 'openai-compatible', baseUrl: `${acme.url}/compat`, apiKey: 'acme-secret-123',
      options: { authStyle: 'query', authQueryParam: 'apikey', paths: { chat: '/x/chat' }, extraBody: { seed: 42 } }
    });
    expect(r.status).toBe(200);
    const c = await chat(t, key.secret, { model: 'compat q/m1' });
    expect(c.json.choices[0].message.content).toBe('compat:42');
    expect(acme.requests.filter((x) => x.path.startsWith('/compat/x/chat')).pop()!.headers['authorization']).toBeUndefined();
  });

  it('survives restart and backup/restore with secrets still encrypted', async () => {
    const exp = await t.admin('POST', '/api/admin/backup/export', { passphrase: 'backup-pass-1' });
    expect(JSON.stringify(exp.json)).not.toContain('sig_9f8e');
    expect(JSON.stringify(exp.json)).not.toContain('acme-secret-123');
    const dataDir = t.dataDir;
    await t.close({ keepData: true });
    t = await createTestApp({ dataDir });
    const p = t.ctx.store.getProvider(P)!;
    expect(p.options.custom?.response.content).toBe('output.text');
    expect(p.headers['X-Signature']).toBe('sig_9f8e7d6c5b4a39281706f5e4d3c2b1a0');
    const r = await chat(t, key.secret, { model: `${NAME}/acme-small` });
    expect(r.json.choices[0].message.content).toBe('Hello from acme-small: hi');

    const fresh = await createTestApp();
    try {
      const rs = await fresh.admin('POST', '/api/admin/backup/restore', { backup: exp.json, passphrase: 'backup-pass-1', mode: 'replace' });
      expect(rs.status).toBe(200);
      const rp = fresh.ctx.store.getProviderByName(NAME)!;
      expect(rp.adapter).toBe('custom-http');
      expect(rp.options.paths?.chat).toBe('/api/v2/engines/{{model}}/generate');
      expect(rp.headers['X-Signature']).toBe('sig_9f8e7d6c5b4a39281706f5e4d3c2b1a0');
      const k2 = await createKey(fresh);
      const r2 = await chat(fresh, k2.secret, { model: `${NAME}/acme-small` });
      expect(r2.json.choices[0].message.content).toBe('Hello from acme-small: hi');
    } finally {
      await fresh.close();
    }
  });
});
