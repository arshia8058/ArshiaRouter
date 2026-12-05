import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { addModel, addProvider, chat, createKey, createTestApp, parseSse, ADMIN_PASS, ADMIN_USER, type TestApp } from '../helpers/testApp.js';

describe('first-run setup', () => {
  it('requires the one-time setup token and creates the admin', async () => {
    const t = await createTestApp({ createAdmin: false });
    try {
      const st = await t.app.inject({ method: 'GET', url: '/api/auth/status' });
      expect(st.json().setupRequired).toBe(true);
      const token = t.ctx.auth.currentSetupToken()!;
      expect(fs.readFileSync(t.ctx.auth.setupTokenFile, 'utf8').trim()).toBe(token);
      const headers = { 'x-arshia-csrf': '1' };
      const bad = await t.app.inject({ method: 'POST', url: '/api/auth/setup', headers, payload: { username: 'boss', password: 'Very-Strong-1234', setupToken: 'wrong' } });
      expect(bad.statusCode).toBe(403);
      const weak = await t.app.inject({ method: 'POST', url: '/api/auth/setup', headers, payload: { username: 'boss', password: 'short', setupToken: token } });
      expect(weak.statusCode).toBe(400);
      const ok = await t.app.inject({ method: 'POST', url: '/api/auth/setup', headers, payload: { username: 'boss', password: 'Very-Strong-1234', setupToken: token } });
      expect(ok.statusCode).toBe(200);
      expect(String(ok.headers['set-cookie'])).toMatch(/HttpOnly/i);
      expect(String(ok.headers['set-cookie'])).toMatch(/SameSite=Strict/i);
      expect(fs.existsSync(t.ctx.auth.setupTokenFile)).toBe(false);
      const again = await t.app.inject({ method: 'POST', url: '/api/auth/setup', headers, payload: { username: 'x', password: 'Very-Strong-1234', setupToken: token } });
      expect(again.statusCode).toBe(409);
    } finally {
      await t.close();
    }
  });
});

describe('admin security', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('protects admin endpoints', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/api/admin/providers' });
    expect(r.statusCode).toBe(401);
  });

  it('rejects mutating requests without CSRF header or from a foreign origin', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/admin/api-keys', headers: { cookie: t.cookie }, payload: { name: 'x' } });
    expect(r.statusCode).toBe(403);
    const r2 = await t.app.inject({ method: 'POST', url: '/api/admin/api-keys', headers: { cookie: t.cookie, 'x-arshia-csrf': '1', origin: 'https://evil.example' }, payload: { name: 'x' } });
    expect(r2.statusCode).toBe(403);
  });

  it('locks out brute-force login attempts', async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) {
      const r = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-arshia-csrf': '1' }, payload: { username: 'ghost', password: 'nope' } });
      last = r.statusCode;
    }
    expect(last).toBe(429);
  });

  it('blocks SSRF to private addresses unless allowed', async () => {
    t.ctx.settings.updateGeneral({ allowPrivateProviderUrls: false });
    for (const url of ['http://127.0.0.1:1234/v1', 'http://169.254.169.254/latest', 'http://localhost/v1', 'file:///etc/passwd', 'http://user:pw@example.com/v1']) {
      const r = await t.admin('POST', '/api/admin/providers', { name: 'ssrf', adapter: 'openai-compatible', baseUrl: url });
      expect(r.status, url).toBe(400);
    }
    t.ctx.settings.updateGeneral({ allowPrivateProviderUrls: true });
  });

  it('blocks connections resolving to private IPs at connect time', async () => {
    const up = await startMockUpstream('X');
    try {
      const pid = await addProvider(t, 'rebind', `${up.url}/v1`, ['k']);
      await addModel(t, pid, 'gpt-mock');
      const key = (await createKey(t)).secret;
      t.ctx.settings.updateGeneral({ allowPrivateProviderUrls: false });
      // the URL was accepted earlier; the connect-time check must still block it
      const r = await chat(t, key, { model: 'rebind/gpt-mock' });
      expect(r.status).toBe(502);
      // a hostname that resolves to a private IP is blocked by the safe DNS lookup
      const dns = await t.admin('POST', '/api/admin/providers', { name: 'dnsname', adapter: 'openai-compatible', baseUrl: `http://localtest.me:${up.port}/v1` });
      expect(dns.status).toBe(200);
      const pidDns = dns.json.id;
      await addModel(t, pidDns, 'gpt-mock');
      const r2 = await chat(t, key, { model: 'dnsname/gpt-mock' });
      expect(r2.status).toBe(502);
      expect(up.requests.length).toBe(0);
      if (pidDns) await t.admin('DELETE', `/api/admin/providers/${pidDns}`);
    } finally {
      t.ctx.settings.updateGeneral({ allowPrivateProviderUrls: true });
      await up.close();
    }
  });

  it('stores provider keys encrypted and never returns them', async () => {
    const res = await t.admin('POST', '/api/admin/providers', { name: 'enc', adapter: 'openai-compatible', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-very-secret-value-1234' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.json)).not.toContain('sk-very-secret-value-1234');
    expect(res.json.keys[0].keyHint).toBe('sk-…1234');
    const row = t.ctx.db.prepare('SELECT key_enc FROM provider_keys WHERE provider_id = ?').get(res.json.id) as any;
    expect(row.key_enc).not.toContain('sk-very');
    expect(row.key_enc.startsWith('v1:')).toBe(true);
    const list = await t.admin('GET', '/api/admin/providers');
    expect(JSON.stringify(list.json)).not.toContain('sk-very-secret-value-1234');
  });

  it('validates input with clear errors', async () => {
    const r = await t.admin('POST', '/api/admin/providers', { name: 'bad name/with slash', adapter: 'openai-compatible', baseUrl: 'https://a.b/v1' });
    expect(r.status).toBe(400);
    const r2 = await t.admin('PUT', '/api/admin/router/settings', { maxAttempts: 999 });
    expect(r2.status).toBe(400);
  });

  it('SQL injection attempts in filters are harmless', async () => {
    const r = await t.admin('GET', `/api/admin/requests?model=${encodeURIComponent("x' OR 1=1; DROP TABLE request_logs; --")}`);
    expect(r.status).toBe(200);
    expect((t.ctx.db.prepare("SELECT name FROM sqlite_master WHERE name='request_logs'").get() as any).name).toBe('request_logs');
  });

  it('changes password and revokes other sessions', async () => {
    const other = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-arshia-csrf': '1' }, payload: { username: ADMIN_USER, password: ADMIN_PASS } });
    const otherCookie = String(other.headers['set-cookie']).split(';')[0];
    const r = await t.admin('POST', '/api/auth/password', { currentPassword: ADMIN_PASS, newPassword: 'An0ther-Strong-Pass' });
    expect(r.status).toBe(200);
    const check = await t.app.inject({ method: 'GET', url: '/api/admin/providers', headers: { cookie: otherCookie } });
    expect(check.statusCode).toBe(401);
    const mine = await t.admin('GET', '/api/admin/providers');
    expect(mine.status).toBe(200);
  });

  it('sends security headers and CORS only for allowed origins', async () => {
    const r = await fetch(`${t.baseUrl}/v1/health`, { headers: { origin: 'https://evil.example' } });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    t.ctx.settings.updateGeneral({ corsOrigins: ['https://app.example'] });
    const r2 = await fetch(`${t.baseUrl}/v1/health`, { headers: { origin: 'https://app.example' } });
    expect(r2.headers.get('access-control-allow-origin')).toBe('https://app.example');
    const pre = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' } });
    expect(pre.status).toBe(204);
    t.ctx.settings.updateGeneral({ corsOrigins: [] });
  });
});

describe('API key management', () => {
  let t: TestApp;
  let up: MockUpstream;
  beforeAll(async () => {
    up = await startMockUpstream('A');
    t = await createTestApp();
    const pid = await addProvider(t, 'p', `${up.url}/v1`, ['k1']);
    await addModel(t, pid, 'gpt-mock');
    await addModel(t, pid, 'shared-model');
  });
  afterAll(async () => {
    await t.close();
    await up.close();
  });

  it('shows the secret only on creation and stores a hash', async () => {
    const k = await createKey(t, { name: 'once' });
    expect(k.secret.startsWith('ar-')).toBe(true);
    const list = await t.admin('GET', '/api/admin/api-keys');
    expect(JSON.stringify(list.json)).not.toContain(k.secret);
    const row = t.ctx.db.prepare('SELECT key_hash FROM api_keys WHERE id = ?').get(k.id) as any;
    expect(row.key_hash).toHaveLength(64);
  });

  it('enforces revoke, regenerate, expiry and allowed models', async () => {
    const k = await createKey(t, { name: 'rev', allowedModels: ['gpt-mock'] });
    expect((await chat(t, k.secret, { model: 'gpt-mock' })).status).toBe(200);
    expect((await chat(t, k.secret, { model: 'shared-model' })).status).toBe(403);
    await t.admin('PUT', `/api/admin/api-keys/${k.id}`, { status: 'revoked' });
    expect((await chat(t, k.secret, { model: 'gpt-mock' })).json.error.code).toBe('api_key_revoked');
    const regen = await t.admin('POST', `/api/admin/api-keys/${k.id}/regenerate`);
    expect((await chat(t, k.secret, { model: 'gpt-mock' })).status).toBe(401);
    expect((await chat(t, regen.json.secret, { model: 'gpt-mock' })).status).toBe(200);
    const exp = await createKey(t, { name: 'exp', expiresAt: Date.now() + 50 });
    await new Promise((r) => setTimeout(r, 80));
    expect((await chat(t, exp.secret, { model: 'gpt-mock' })).json.error.code).toBe('api_key_expired');
  });

  it('enforces rpm, daily and token limits', async () => {
    const rpm = await createKey(t, { name: 'rpm', rpmLimit: 2 });
    expect((await chat(t, rpm.secret, { model: 'gpt-mock' })).status).toBe(200);
    expect((await chat(t, rpm.secret, { model: 'gpt-mock' })).status).toBe(200);
    const third = await chat(t, rpm.secret, { model: 'gpt-mock' });
    expect(third.status).toBe(429);
    expect(third.json.error.code).toBe('rate_limit_exceeded');

    const daily = await createKey(t, { name: 'daily', dailyRequestLimit: 1 });
    expect((await chat(t, daily.secret, { model: 'gpt-mock' })).status).toBe(200);
    expect((await chat(t, daily.secret, { model: 'gpt-mock' })).json.error.code).toBe('daily_limit_exceeded');

    const tok = await createKey(t, { name: 'tok', tokenLimit: 10 });
    expect((await chat(t, tok.secret, { model: 'gpt-mock' })).status).toBe(200); // 8 tokens
    expect((await chat(t, tok.secret, { model: 'gpt-mock' })).status).toBe(200); // 16 tokens
    expect((await chat(t, tok.secret, { model: 'gpt-mock' })).json.error.code).toBe('usage_limit_exceeded');
    await t.admin('POST', `/api/admin/api-keys/${tok.id}/reset-usage`);
    expect((await chat(t, tok.secret, { model: 'gpt-mock' })).status).toBe(200);
  });

  it('updates usage counters in the database', async () => {
    const k = await createKey(t, { name: 'usage' });
    await chat(t, k.secret, { model: 'gpt-mock' });
    t.ctx.logs.flush();
    const row = (await t.admin('GET', '/api/admin/api-keys')).json.find((x: any) => x.id === k.id);
    expect(row.requestsTotal).toBe(1);
    expect(row.tokensTotal).toBe(8);
    expect(row.lastUsedAt).toBeGreaterThan(0);
  });
});

describe('provider management and analytics', () => {
  let t: TestApp;
  let up: MockUpstream;
  beforeAll(async () => {
    up = await startMockUpstream('A');
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
    await up.close();
  });

  it('tests a draft connection, creates, syncs models, tests a model', async () => {
    const draft = await t.admin('POST', '/api/admin/providers/test-draft', { adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'k' });
    expect(draft.json.ok).toBe(true);
    expect(draft.json.modelCount).toBe(3);
    const pid = await addProvider(t, 'main', `${up.url}/v1`, ['k1', 'k2']);
    const test = await t.admin('POST', `/api/admin/providers/${pid}/test`, {});
    expect(test.json.ok).toBe(true);
    expect(test.json.results).toHaveLength(2);
    const sync = await t.admin('POST', `/api/admin/providers/${pid}/sync-models`);
    expect(sync.json.added).toBe(3);
    const again = await t.admin('POST', `/api/admin/providers/${pid}/sync-models`);
    expect(again.json.added).toBe(0);
    const models = (await t.admin('GET', '/api/admin/models')).json;
    const embed = models.find((m: any) => m.upstreamId === 'embed-mock');
    expect(embed.category).toBe('embedding');
    const chatModel = models.find((m: any) => m.upstreamId === 'gpt-mock');
    const mt = await t.admin('POST', `/api/admin/models/${chatModel.id}/test`);
    expect(mt.json.success).toBe(true);
    expect(mt.json.valid).toBe(true);
    expect(mt.json.output).toBe('hello from A');
    const et = await t.admin('POST', `/api/admin/models/${embed.id}/test`);
    expect(et.json.success && et.json.valid).toBe(true);
    const bulk = await t.admin('POST', '/api/admin/models/bulk', { ids: [embed.id], action: 'disable' });
    expect(bulk.json.affected).toBe(1);
  });

  it('test-draft for an existing provider uses its stored key when apiKey is omitted', async () => {
    const auth = await startMockUpstream('S');
    let pid = 0;
    try {
      auth.modes.set('default', 'fail401');
      auth.modes.set('stored-secret', 'ok');
      pid = await addProvider(t, 'stored-key', `${auth.url}/v1`, ['stored-secret']);
      const r = await t.admin('POST', '/api/admin/providers/test-draft', { adapter: 'openai-compatible', baseUrl: `${auth.url}/v1`, providerId: pid });
      expect(r.status).toBe(200);
      expect(r.json.ok).toBe(true);
      expect(auth.requests.at(-1)?.key).toBe('stored-secret');
    } finally {
      if (pid) await t.admin('DELETE', `/api/admin/providers/${pid}`);
      await auth.close();
    }
  });

  it('reports analytics, overview, events and system info', async () => {
    const key = (await createKey(t)).secret;
    await chat(t, key, { model: 'gpt-mock' });
    await chat(t, key, { model: 'gpt-mock', stream: true });
    const a = await t.admin('GET', '/api/admin/analytics?range=24h');
    expect(a.status).toBe(200);
    expect(a.json.totals.requests).toBeGreaterThanOrEqual(2);
    expect(a.json.series.length).toBeGreaterThan(20);
    expect(a.json.providers[0].name).toBe('main');
    const o = await t.admin('GET', '/api/admin/overview');
    expect(o.json.routerStatus).toBe('healthy');
    expect(o.json.models.total).toBe(3);
    const ev = await t.admin('GET', '/api/admin/events?category=admin');
    expect(ev.json.items.length).toBeGreaterThan(0);
    const sys = await t.admin('GET', '/api/admin/system');
    expect(sys.json.schemaVersion).toBe(2);
    const hc = await t.admin('POST', '/api/admin/router/health-check');
    expect(hc.json.results[0].ok).toBe(2);
  });

  it('deletes providers with cascading keys and models', async () => {
    const list = (await t.admin('GET', '/api/admin/providers')).json;
    const r = await t.admin('DELETE', `/api/admin/providers/${list[0].id}`);
    expect(r.status).toBe(200);
    expect((t.ctx.db.prepare('SELECT COUNT(*) c FROM models').get() as any).c).toBe(0);
    expect((t.ctx.db.prepare('SELECT COUNT(*) c FROM provider_keys').get() as any).c).toBe(0);
  });
});

describe('anthropic adapter end-to-end', () => {
  let t: TestApp;
  let up: MockUpstream;
  let key: string;
  beforeAll(async () => {
    up = await startMockUpstream('claude');
    t = await createTestApp();
    const res = await t.admin('POST', '/api/admin/providers', { name: 'anth', adapter: 'anthropic', baseUrl: `${up.url}/anthropic/v1`, apiKey: 'sk-ant-test-123456' });
    await addModel(t, res.json.id, 'claude-mock');
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t.close();
    await up.close();
  });

  it('translates non-streaming requests and responses', async () => {
    const r = await chat(t, key, {
      model: 'claude-mock',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'weather?' }
      ],
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }]
    });
    expect(r.status).toBe(200);
    expect(r.json.object).toBe('chat.completion');
    expect(r.json.choices[0].message.content).toBe('anthropic:claude');
    expect(r.json.choices[0].message.tool_calls[0].function.name).toBe('get_weather');
    expect(JSON.parse(r.json.choices[0].message.tool_calls[0].function.arguments)).toEqual({ city: 'Tehran' });
    expect(r.json.choices[0].finish_reason).toBe('tool_calls');
    expect(r.json.usage.total_tokens).toBe(18);
    const sent = up.requests.at(-1)!;
    expect(sent.path).toBe('/anthropic/v1/messages');
    expect(sent.headers['x-api-key']).toBe('sk-ant-test-123456');
    expect(sent.body.system).toBe('be brief');
    expect(sent.body.tools[0].input_schema.type).toBe('object');
    expect(sent.body.max_tokens).toBe(4096);
  });

  it('translates streaming events to OpenAI chunks', async () => {
    const r = await chat(t, key, { model: 'claude-mock', stream: true, stream_options: { include_usage: true } });
    const ev = parseSse(r.text);
    expect(ev.at(-1)).toBe('[DONE]');
    const chunks = ev.filter((e) => e !== '[DONE]');
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? '').join('')).toBe('anthropic:claude');
    const args = chunks.flatMap((c) => c.choices[0]?.delta?.tool_calls ?? []).map((tc: any) => tc.function.arguments).join('');
    expect(JSON.parse(args)).toEqual({ city: 'Tehran' });
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe('tool_calls');
    expect(chunks.at(-1).usage).toEqual({ prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });
  });
});
