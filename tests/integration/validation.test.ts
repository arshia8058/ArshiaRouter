import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/testApp.js';

/** Request validation (zod 4): error response shape the panel relies on, and PATCH-style settings updates. */
describe('admin request validation', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('invalid bodies answer 400 with { error: "ورودی نامعتبر — path: message…", code }', async () => {
    const r = await t.admin('POST', '/api/admin/providers', { name: 'a/b', adapter: '', baseUrl: 5 });
    expect(r.status).toBe(400);
    expect(Object.keys(r.json).sort()).toEqual(['code', 'error']);
    expect(r.json.code).toBeNull();
    expect(r.json.error).toMatch(/^ورودی نامعتبر — /);
    expect(r.json.error).toContain('name: نام نباید شامل / باشد');
    expect(r.json.error).toContain('baseUrl: ');
    // at most 4 issues joined with the Persian comma
    expect(r.json.error.split('، ').length).toBeLessThanOrEqual(4);

    const s = await t.admin('PUT', '/api/admin/router/settings', { maxAttempts: 999, strategy: 'nope' });
    expect(s.status).toBe(400);
    expect(s.json.error).toMatch(/^ورودی نامعتبر — .*maxAttempts/);
    expect(s.json.error).toContain('strategy');

    const caps = await t.admin('POST', '/api/admin/providers', { name: 'p1', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', headers: { 'bad header': 'x' } });
    expect(caps.status).toBe(400);
    expect(caps.json.error).toContain('نام هدر نامعتبر است');
  });

  it('PUT router/general settings only changes the keys that were sent (no defaults re-applied)', async () => {
    const r1 = await t.admin('PUT', '/api/admin/router/settings', { maxAttempts: 9, strategy: 'round_robin', streamingEnabled: false, defaultModel: 'x/y' });
    expect(r1.status).toBe(200);
    const r2 = await t.admin('PUT', '/api/admin/router/settings', { retryBackoffMs: 500 });
    expect(r2.status).toBe(200);
    expect(r2.json).toMatchObject({ maxAttempts: 9, strategy: 'round_robin', streamingEnabled: false, defaultModel: 'x/y', retryBackoffMs: 500 });
    expect((await t.admin('GET', '/api/admin/router/settings')).json).toMatchObject({ maxAttempts: 9, strategy: 'round_robin', retryBackoffMs: 500 });

    const g1 = await t.admin('PUT', '/api/admin/settings', { instanceName: 'Mine', logRetentionDays: 5, corsOrigins: ['https://a.example'] });
    expect(g1.status).toBe(200);
    const g2 = await t.admin('PUT', '/api/admin/settings', { maxRequestBodyMb: 10 });
    expect(g2.status).toBe(200);
    expect(g2.json).toMatchObject({ instanceName: 'Mine', logRetentionDays: 5, corsOrigins: ['https://a.example'], maxRequestBodyMb: 10 });
    // an empty PUT is a no-op
    const g3 = await t.admin('PUT', '/api/admin/settings', {});
    expect(g3.json).toEqual(g2.json);
  });

  it('query strings are coerced and defaulted (request logs paging)', async () => {
    const r = await t.admin('GET', '/api/admin/requests?page=1&pageSize=5');
    expect(r.status).toBe(200);
    const bad = await t.admin('GET', '/api/admin/requests?pageSize=1');
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/^ورودی نامعتبر — pageSize: /);
  });
});
