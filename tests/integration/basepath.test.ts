import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { addModel, addProvider, chat, createKey, createTestApp, type TestApp } from '../helpers/testApp.js';

describe('mounted under BASE_PATH', () => {
  let up: MockUpstream;
  let t: TestApp;
  let webDir: string;
  beforeAll(async () => {
    up = await startMockUpstream('A');
    webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-web-'));
    fs.mkdirSync(path.join(webDir, 'assets'));
    fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><head><title>x</title></head><body></body></html>');
    fs.writeFileSync(path.join(webDir, 'assets', 'app.js'), 'console.log(1)');
    t = await createTestApp({ config: { basePath: '/router', webDir } });
    // helper's admin() uses un-prefixed urls; prefix them for this suite
    const orig = t.admin.bind(t);
    t.admin = (m, u, b) => orig(m, `/router${u}`, b);
  });
  afterAll(async () => {
    await t.close();
    await up.close();
    fs.rmSync(webDir, { recursive: true, force: true });
  });

  it('serves panel with injected base, assets, and redirects bare base to trailing slash', async () => {
    const html = await t.app.inject({ url: '/router/' });
    expect(html.statusCode).toBe(200);
    expect(html.body).toContain('<meta name="arshia-base" content="/router/" />');
    expect((await t.app.inject({ url: '/router/assets/app.js' })).statusCode).toBe(200);
    const r = await t.app.inject({ url: '/router' });
    expect(r.statusCode).toBe(301);
    expect(r.headers.location).toBe('/router/');
    expect((await t.app.inject({ url: '/router/healthz' })).json()).toEqual({ ok: true });
  });

  it('admin API, session cookie path and /v1 gateway work under the prefix', async () => {
    const login = await t.app.inject({ method: 'POST', url: '/router/api/auth/login', headers: { 'x-arshia-csrf': '1' }, payload: { username: 'admin', password: 'Sup3r-Secret-Pass!' } });
    expect(String(login.headers['set-cookie'])).toContain('Path=/router/');
    const pid = await addProvider(t, 'p', `${up.url}/v1`, ['sk-base-path-1']);
    await addModel(t, pid, 'gpt-mock');
    const key = await createKey(t);
    const res = await fetch(`${t.baseUrl}/router/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-mock', messages: [{ role: 'user', content: 'hi' }] })
    });
    expect(res.status).toBe(200);
    // hosts that strip the prefix themselves still reach the app
    expect((await chat(t, key.secret, { model: 'gpt-mock' })).status).toBe(200);
    const sys = await t.admin('GET', '/api/admin/system');
    expect(sys.json.basePath).toBe('/router');
    expect(['node:sqlite', 'sql.js (WASM)']).toContain(sys.json.dbDriver);
  });
});
