import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKey, createTestApp, type TestApp } from '../helpers/testApp.js';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';

/**
 * QA 1.5.1 — a provider change that arrives while an automatic sync is still running (new base
 * URL, a key added) used to *join* the running sync, which had already read the old URL / keys,
 * so the new upstream was never discovered and a failed status could stick.
 */
async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe('automatic model sync: changes made while a sync is running', () => {
  let t: TestApp;
  let up: MockUpstream;
  let up2: MockUpstream;
  let key: string;
  const listIds = async () => {
    const r = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    return ((await r.json()) as any).data.map((m: any) => m.id) as string[];
  };
  const settled = (id: number) =>
    waitFor(async () => {
      const v = await t.admin('GET', `/api/admin/providers/${id}`);
      return v.json.modelSync && v.json.modelSync.state !== 'running' && v.json;
    });

  beforeAll(async () => {
    up = await startMockUpstream('race-a');
    up.models = ['old-model'];
    up2 = await startMockUpstream('race-b');
    up2.models = ['new-model'];
    t = await createTestApp();
    t.ctx.settings.updateRouter({ autoSyncModels: true });
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t.close();
    await up.close();
    await up2.close();
  });

  it('a base URL changed during the create-time sync is synced from the new upstream afterwards', async () => {
    up.delayMs = 400;
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Race Move', adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'sk-race-1111111111' });
    expect(c.status).toBe(200);
    const u = await t.admin('PUT', `/api/admin/providers/${c.json.id}`, { baseUrl: `${up2.url}/v1`, confirmKeyTransfer: true });
    expect(u.status).toBe(200);
    up.delayMs = 0;
    await waitFor(async () => (await listIds()).includes('race-move/new-model'));
    const v = await settled(c.json.id);
    expect(v.modelSync).toMatchObject({ ok: true, trigger: 'update' });
  });

  it('a key added while the keyless create-time sync is still failing re-syncs with that key', async () => {
    up2.models = ['keyed-model'];
    up2.modes.set('default', 'fail401');
    up2.delayMs = 400;
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Race Key', adapter: 'openai-compatible', baseUrl: `${up2.url}/v1` });
    expect(c.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    up2.modes.set('default', 'ok'); // the key "fixes" the upstream from now on
    const k = await t.admin('POST', `/api/admin/providers/${c.json.id}/keys`, { label: 'main', key: 'sk-racekey-1111111111' });
    expect(k.status).toBe(200);
    up2.delayMs = 0;
    await waitFor(async () => (await listIds()).includes('race-key/keyed-model'));
    const v = await settled(c.json.id);
    expect(v.modelSync).toMatchObject({ ok: true, trigger: 'key' });
  });

  it('an upstream error that echoes the API key is stored and returned redacted (provider card, sync-models response)', async () => {
    up2.modes.set('default', 'echoKey');
    const secret = 'sk-echo-SECRETVALUE123456';
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Echo Key', adapter: 'openai-compatible', baseUrl: `${up2.url}/v1`, apiKey: secret });
    const v = await settled(c.json.id);
    expect(v.modelSync.ok).toBe(false);
    expect(JSON.stringify(v)).not.toContain('SECRETVALUE123456');
    expect(String(t.ctx.settings.getState(`provider-sync:${c.json.id}`))).not.toContain('SECRETVALUE123456');
    const m = await t.admin('POST', `/api/admin/providers/${c.json.id}/sync-models`, {});
    expect(m.status).toBe(502);
    expect(JSON.stringify(m.json)).not.toContain('SECRETVALUE123456');
    up2.modes.set('default', 'ok');
  });
});
