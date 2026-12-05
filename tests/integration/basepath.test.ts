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
    fs.writeFileSync(path.join(webDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(webDir, '.env'), 'SECRET=1');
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

  it('static files: cache headers, SPA fallback, 404s and path-traversal attempts', async () => {
    const asset = await t.app.inject({ url: '/router/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe('console.log(1)');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const icon = await t.app.inject({ url: '/router/favicon.svg' });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
    // client-side routes fall back to index.html; missing files with an extension and missing assets do not
    for (const u of ['/router/combos', '/router/settings/system', '/combos']) {
      const r = await t.app.inject({ url: u });
      expect(r.statusCode, u).toBe(200);
      expect(r.body, u).toContain('arshia-base');
    }
    expect((await t.app.inject({ url: '/router/assets/missing.js' })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/router/missing.png' })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/router/.env' })).body).not.toContain('SECRET');
    for (const u of ['/router/../package.json', '/router/assets/..%2f..%2fpackage.json', '/router/%2e%2e/%2e%2e/etc/passwd', '/router/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/router/..%5c..%5cetc%5cpasswd', '/router/assets/']) {
      const r = await t.app.inject({ url: u });
      expect(r.body, u).not.toContain('root:');
      expect(r.body, u).not.toContain('"name"');
      expect(r.body, u).not.toMatch(/<a href=/); // never a directory listing
    }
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
