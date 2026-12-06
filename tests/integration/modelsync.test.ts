import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chat, createKey, createTestApp, type TestApp } from '../helpers/testApp.js';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { routerSettingsSchema } from '../../server/src/services/settings.js';

/**
 * 1.5.1 — "I add a new provider and Hermes doesn't see its models".
 * The panel only synced models client-side right after creating a provider; a provider created
 * through the API, a key added later, or a changed base URL left the catalog empty/stale until
 * someone pressed "Fetch models". The server now syncs in the background on those events.
 */
async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe('1.5.1 automatic model sync', () => {
  let t: TestApp;
  let up: MockUpstream;
  let up2: MockUpstream;
  let key: string;

  const listIds = async () => {
    const r = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    return { res: r, ids: ((await r.json()) as any).data.map((m: any) => m.id) as string[] };
  };

  beforeAll(async () => {
    up = await startMockUpstream('sync-a');
    up.models = ['fresh-model-a', 'fresh-model-b'];
    up2 = await startMockUpstream('sync-b');
    up2.models = ['moved-model'];
    t = await createTestApp();
    t.ctx.settings.updateRouter({ autoSyncModels: true });
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t.close();
    await up.close();
    await up2.close();
  });

  it('automatic model sync is on by default', () => {
    expect(routerSettingsSchema.parse({}).autoSyncModels).toBe(true);
  });

  it('a provider created through the admin API gets its models without a manual "Fetch models", enabled and routable', async () => {
    up.delayMs = 300; // the create call must not wait for discovery
    const t0 = Date.now();
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Fresh Relay', adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'sk-fresh-1111111111' });
    expect(c.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(280);
    up.delayMs = 0;
    const ids = await waitFor(async () => {
      const l = await listIds();
      return l.ids.includes('fresh-model-a') && l.ids;
    });
    expect(ids).toEqual(expect.arrayContaining(['fresh-model-a', 'fresh-model-b', 'fresh-relay/fresh-model-a', 'Fresh Relay/fresh-model-b']));
    const r = await chat(t, key, { model: 'fresh-relay/fresh-model-b' });
    expect(r.status).toBe(200);
    const view = await t.admin('GET', `/api/admin/providers/${c.json.id}`);
    expect(view.json.modelCount).toBe(2);
    expect(view.json.modelSync).toMatchObject({ ok: true, added: 2, total: 2, trigger: 'create' });
  });

  it('a failed automatic sync is recorded on the provider (shown in the panel) and a key added later re-syncs', async () => {
    up2.modes.set('default', 'fail401');
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Needs Key', adapter: 'openai-compatible', baseUrl: `${up2.url}/v1` });
    expect(c.status).toBe(200);
    const failed = await waitFor(async () => {
      const v = await t.admin('GET', `/api/admin/providers/${c.json.id}`);
      return v.json.modelSync && v.json.modelSync.state !== 'running' && v.json.modelSync;
    });
    expect(failed.ok).toBe(false);
    expect(String(failed.error)).not.toBe('');
    up2.modes.set('default', 'ok');
    const k = await t.admin('POST', `/api/admin/providers/${c.json.id}/keys`, { label: 'main', key: 'sk-later-1111111111' });
    expect(k.status).toBe(200);
    await waitFor(async () => (await listIds()).ids.includes('needs-key/moved-model'));
    const v = await t.admin('GET', `/api/admin/providers/${c.json.id}`);
    expect(v.json.modelSync).toMatchObject({ ok: true, trigger: 'key' });
  });

  it('changing the base URL re-syncs from the new upstream; the panel\'s own sync call joins an in-flight one (no duplicates)', async () => {
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Mover', adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'sk-move-1111111111' });
    await waitFor(async () => (await listIds()).ids.includes('mover/fresh-model-a'));
    up2.delayMs = 200;
    const u = await t.admin('PUT', `/api/admin/providers/${c.json.id}`, { baseUrl: `${up2.url}/v1`, confirmKeyTransfer: true });
    expect(u.status).toBe(200);
    const manual = await t.admin('POST', `/api/admin/providers/${c.json.id}/sync-models`, {});
    expect(manual.status).toBe(200);
    up2.delayMs = 0;
    const ids = (await listIds()).ids;
    expect(ids).toContain('mover/moved-model');
    expect(ids.filter((i) => i === 'mover/moved-model').length).toBe(1);
    const rows = (await t.admin('GET', '/api/admin/models')).json.filter((m: any) => m.providerId === c.json.id && m.upstreamId === 'moved-model');
    expect(rows.length).toBe(1);
  });

  it('registering a model by hand that automatic discovery already added adopts the row instead of 409 (API clients keep working)', async () => {
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Adopt', adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'sk-adopt-1111111111' });
    await waitFor(async () => (await listIds()).ids.includes('adopt/fresh-model-a'));
    const m = await t.admin('POST', '/api/admin/models', { providerId: c.json.id, upstreamId: 'fresh-model-a', contextLength: 8192 });
    expect(m.status).toBe(200);
    expect(m.json).toMatchObject({ upstreamId: 'fresh-model-a', contextLength: 8192, source: 'manual' });
    const rows = (await t.admin('GET', '/api/admin/models')).json.filter((x: any) => x.providerId === c.json.id && x.upstreamId === 'fresh-model-a');
    expect(rows.length).toBe(1);
    // a model that was already registered by hand is still a conflict
    expect((await t.admin('POST', '/api/admin/models', { providerId: c.json.id, upstreamId: 'fresh-model-a' })).status).toBe(409);
  });

  it('autoSyncModels=false keeps the old manual behaviour', async () => {
    t.ctx.settings.updateRouter({ autoSyncModels: false });
    const c = await t.admin('POST', '/api/admin/providers', { name: 'Manual Only', adapter: 'openai-compatible', baseUrl: `${up.url}/v1`, apiKey: 'sk-man-1111111111' });
    await new Promise((r) => setTimeout(r, 300));
    expect((await t.admin('GET', `/api/admin/providers/${c.json.id}`)).json.modelCount).toBe(0);
    t.ctx.settings.updateRouter({ autoSyncModels: true });
  });
});
