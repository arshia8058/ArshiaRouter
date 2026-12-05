import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore — plain ESM helper
import { startMockLlm } from '../../scripts/mock-llm.mjs';
import { createKey, createTestApp, type TestApp } from '../helpers/testApp.js';
import { isAlwaysBlockedAddress, isPrivateAddress, validateBaseUrl } from '../../server/src/security/ssrf.js';

const KEY_A = 'sk-SECRET-AAAA-0123456789abcdef';
const KEY_B = 'sk-SECRET-BBBB-fedcba9876543210';
const HDR_SECRET = 'hdr-SECRET-9f8e7d6c5b4a39281706';

describe('security: secrets never leave the backend, SSRF, key isolation, auth throttling', () => {
  let t: TestApp;
  let mock: any;
  let key: string;
  let idA: number;

  beforeAll(async () => {
    mock = await startMockLlm();
    t = await createTestApp();
    const a = await t.admin('POST', '/api/admin/providers', { name: 'A', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: KEY_A, headers: { 'X-Upstream-Token': HDR_SECRET, 'X-Client': 'plain' } });
    const b = await t.admin('POST', '/api/admin/providers', { name: 'B', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: KEY_B });
    idA = a.json.id;
    for (const id of [a.json.id, b.json.id]) await t.admin('POST', `/api/admin/providers/${id}/sync-models`, {});
    await t.admin('POST', '/api/admin/combos', { name: 'ab', models: ['A/mock-tools', 'B/mock-tools'] });
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t?.close();
    await mock?.close();
  });

  it('each provider only ever receives its own key (direct, bare id, combo, diagnostics)', async () => {
    mock.log.length = 0;
    const h = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
    for (const model of ['A/mock-tools', 'B/mock-tools', 'ab']) {
      const r = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: h, body: JSON.stringify({ model, messages: [{ role: 'user', content: `${model} NO_TOOLS` }] }) });
      expect(r.status).toBe(200);
    }
    await t.admin('POST', `/api/admin/providers/${idA}/diagnose`, { checks: ['chat'], model: 'mock-tools' });
    const seen = mock.log.filter((e: any) => e.path === '/v1/chat/completions').map((e: any) => ({ key: e.headers.authorization, hdr: e.headers['x-upstream-token'], text: e.body.messages?.[0]?.content }));
    expect(seen.find((s: any) => s.text === 'A/mock-tools NO_TOOLS')).toMatchObject({ key: `Bearer ${KEY_A}`, hdr: HDR_SECRET });
    expect(seen.find((s: any) => s.text === 'B/mock-tools NO_TOOLS')).toMatchObject({ key: `Bearer ${KEY_B}`, hdr: undefined });
    expect(seen.find((s: any) => s.text === 'ab NO_TOOLS')).toMatchObject({ key: `Bearer ${KEY_A}`, hdr: HDR_SECRET });
  });

  it('no admin API response (incl. backup export without passphrase, logs, tests) contains a raw key or secret header', async () => {
    // make the upstream echo a key into an error so it lands in logs/tests if not redacted
    await t.admin('POST', '/api/admin/providers/test-draft', { adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: 'bad-key' });
    const urls = [
      '/api/admin/providers', `/api/admin/providers/${idA}`, '/api/admin/models', '/api/admin/overview', '/api/admin/combos', '/api/admin/events', '/api/admin/requests',
      '/api/admin/model-tests', '/api/admin/settings', '/api/admin/system', '/api/admin/api-keys', '/api/admin/router/state', `/api/admin/providers/${idA}/errors`
    ];
    for (const u of urls) {
      const r = await t.admin('GET', u);
      const body = JSON.stringify(r.json);
      expect(body, u).not.toContain(KEY_A);
      expect(body, u).not.toContain(KEY_B);
      expect(body, u).not.toContain(HDR_SECRET);
      expect(body, u).not.toContain(key);
    }
    const exp = await t.app.inject({ method: 'POST', url: '/api/admin/backup/export', headers: { cookie: t.cookie, 'x-arshia-csrf': '1' }, payload: {} });
    expect(exp.statusCode).toBe(200);
    for (const s of [KEY_A, KEY_B, HDR_SECRET]) expect(exp.body).not.toContain(s);
    const prov = (await t.admin('GET', `/api/admin/providers/${idA}`)).json;
    expect(prov.keys[0].keyHint).toMatch(/cdef$/);
    expect(prov.headers.find((h: any) => h.name === 'X-Upstream-Token')).toMatchObject({ secret: true });
    expect(prov.headers.find((h: any) => h.name === 'X-Client')).toMatchObject({ value: 'plain', secret: false });
  });

  it('re-pointing a provider with stored keys to another host requires explicit confirmation; drafts never send stored keys to another host', async () => {
    const r = await t.admin('PUT', `/api/admin/providers/${idA}`, { baseUrl: `${mock.base}/other/v1`.replace('127.0.0.1', 'localhost') });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('confirm_key_transfer');
    mock.log.length = 0;
    const d = await t.admin('POST', '/api/admin/providers/test-draft', { adapter: 'openai-compatible', baseUrl: mock.openai.replace('127.0.0.1', 'localhost'), providerId: idA, headers: { 'X-Upstream-Token': '' } });
    expect(d.status).toBe(200);
    const sent = mock.log.at(-1);
    expect(sent.headers.authorization).toBeUndefined();
    expect(sent.headers['x-upstream-token'] ?? '').toBe('');
    // same origin → stored key reused (editing an existing provider)
    mock.log.length = 0;
    await t.admin('POST', '/api/admin/providers/test-draft', { adapter: 'openai-compatible', baseUrl: mock.openai, providerId: idA });
    expect(mock.log.at(-1).headers.authorization).toBe(`Bearer ${KEY_A}`);
    const ok = await t.admin('PUT', `/api/admin/providers/${idA}`, { baseUrl: mock.openai.replace('127.0.0.1', 'localhost'), confirmKeyTransfer: true });
    expect(ok.status).toBe(200);
    await t.admin('PUT', `/api/admin/providers/${idA}`, { baseUrl: mock.openai, confirmKeyTransfer: true });
  });

  it('link-local / cloud metadata addresses are blocked even with "allow local network providers" on', async () => {
    expect(t.ctx.settings.general.allowPrivateProviderUrls).toBe(true);
    for (const u of ['http://169.254.169.254/latest', 'http://[::ffff:169.254.169.254]/v1', 'http://metadata.google.internal/computeMetadata/v1', 'http://[fe80::1]/v1', 'http://100.100.100.200/']) {
      const r = await t.admin('POST', '/api/admin/providers', { name: `meta-${Math.random()}`, adapter: 'openai-compatible', baseUrl: u });
      expect(r.status, u).toBe(400);
    }
    expect(isAlwaysBlockedAddress('169.254.170.2')).toBe(true);
    expect(isAlwaysBlockedAddress('::ffff:a9fe:a9fe')).toBe(true);
    // v1.3.1 bug: the hex form of an IPv4-mapped loopback was not treated as private
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateAddress(new URL('http://[::ffff:127.0.0.1]/').hostname)).toBe(true);
    expect(isPrivateAddress('64:ff9b::a00:1')).toBe(true);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);
    expect(() => validateBaseUrl('http://[::ffff:127.0.0.1]:11434/v1', false)).toThrow();
    expect(isAlwaysBlockedAddress('127.0.0.1')).toBe(false);
    expect(() => validateBaseUrl('http://127.0.0.1:11434/v1', true)).not.toThrow(); // local Ollama allowed when enabled
    expect(() => validateBaseUrl('http://127.0.0.1:11434/v1', false)).toThrow();
  });

  it('throttles repeated invalid API keys from one IP (429 + retry-after)', async () => {
    let last: Response | null = null;
    for (let i = 0; i < 62; i++) last = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ar-wrong-${i}` } });
    expect(last!.status).toBe(429);
    expect(last!.headers.get('retry-after')).toBe('60');
    expect((await last!.json()).error.code).toBe('too_many_auth_failures');
    t.ctx.ipLimiter = new (t.ctx.ipLimiter.constructor as any)(60_000);
  });
});
