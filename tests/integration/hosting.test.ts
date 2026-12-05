import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../server/src/config.js';
import { createContext, type AppContext } from '../../server/src/context.js';
import { buildApp } from '../../server/src/app.js';
import { resolvePublicUrl } from '../../server/src/services/publicurl.js';
import { createTestApp, type TestApp } from '../helpers/testApp.js';

const freePort = () =>
  new Promise<number>((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

describe('Pterodactyl-style hosting (SERVER_PORT, no PORT)', () => {
  const saved = { ...process.env };
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let dataDir: string;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    delete process.env.PORT;
    delete process.env.HOST;
    process.env.SERVER_PORT = String(port);
    process.env.SERVER_IP = '203.0.113.10';
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-host-'));
    const config = loadConfig({ dataDir, quiet: true, webDir: path.join(dataDir, 'no-web'), adminUsername: 'admin', adminPassword: 'Sup3r-Secret-Pass!' });
    expect(config.port).toBe(port);
    expect(config.portSource).toBe('SERVER_PORT');
    expect(config.host).toBe('0.0.0.0');
    ctx = await createContext(config);
    app = await buildApp(ctx);
    await app.listen({ port: config.port, host: config.host });
    ctx.listenPort = port;
    ctx.publicUrl.set(await resolvePublicUrl({ port, basePath: config.basePath, savedOrigin: ctx.publicUrl.savedOrigin }));
  });
  afterAll(async () => {
    process.env = saved;
    await app.close();
    await ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('actually listens on SERVER_PORT and reports SERVER_IP:SERVER_PORT', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(await res.json()).toEqual({ ok: true });
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-arshia-csrf': '1' },
      body: JSON.stringify({ username: 'admin', password: 'Sup3r-Secret-Pass!' })
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const pu = await (await fetch(`http://127.0.0.1:${port}/api/admin/public-url`, { headers: { cookie } })).json();
    expect(pu).toMatchObject({ panelUrl: `http://203.0.113.10:${port}/`, apiBaseUrl: `http://203.0.113.10:${port}/v1`, source: 'SERVER_IP', port, portSource: 'SERVER_PORT' });
    // a visit over loopback is never learned
    expect(pu.learnedOrigin).toBeNull();
  });
});

describe('public origin learned from authenticated admin visits', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('unauthenticated requests never set it; admin requests do, and it persists', async () => {
    await t.app.inject({ url: '/api/admin/overview', headers: { host: 'attacker.example', 'x-forwarded-host': 'attacker.example' } });
    await t.app.inject({ url: '/api/auth/status', headers: { host: 'attacker.example' } });
    expect(t.ctx.publicUrl.savedOrigin).toBeNull();

    const r = await t.app.inject({ url: '/api/admin/public-url', headers: { cookie: t.cookie, host: 'ai.example.com', 'x-forwarded-proto': 'https' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ panelUrl: 'https://ai.example.com/', apiBaseUrl: 'https://ai.example.com/v1', source: 'learned', learnedOrigin: 'https://ai.example.com' });
    expect(t.ctx.settings.getState('publicOrigin')).toBe('https://ai.example.com');

    const sys = await t.admin('GET', '/api/admin/system');
    expect(sys.json.port).toBeTypeOf('number');
    expect(sys.json.portSource).toBeDefined();
  });

  it('saved origin is used on the next start (before discovery)', async () => {
    const r = await resolvePublicUrl({ port: 25001, basePath: '', env: {}, savedOrigin: t.ctx.publicUrl.savedOrigin });
    expect(r).toMatchObject({ source: 'saved', panelUrl: 'https://ai.example.com/' });
  });
});
