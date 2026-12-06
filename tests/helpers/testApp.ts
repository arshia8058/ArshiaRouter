import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AppConfig } from '../../server/src/config.js';
import { createContext, type AppContext } from '../../server/src/context.js';
import { buildApp } from '../../server/src/app.js';

export interface TestApp {
  app: FastifyInstance;
  ctx: AppContext;
  dataDir: string;
  baseUrl: string;
  cookie: string;
  admin(method: string, url: string, body?: unknown): Promise<{ status: number; json: any }>;
  close(opts?: { keepData?: boolean }): Promise<void>;
}

export const ADMIN_USER = 'admin';
export const ADMIN_PASS = 'Sup3r-Secret-Pass!';

export async function createTestApp(opts: { dataDir?: string; createAdmin?: boolean; config?: Partial<AppConfig> } = {}): Promise<TestApp> {
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-test-'));
  const config = loadConfig({
    dataDir,
    quiet: true,
    port: 0,
    host: '127.0.0.1',
    webDir: path.join(dataDir, 'no-web'),
    adminUsername: opts.createAdmin === false ? undefined : ADMIN_USER,
    adminPassword: opts.createAdmin === false ? undefined : ADMIN_PASS,
    secretKey: undefined,
    ...opts.config
  });
  const ctx = await createContext(config);
  ctx.settings.updateGeneral({ allowPrivateProviderUrls: true });
  // tests register models explicitly; tests/integration/modelsync.test.ts turns automatic discovery back on
  ctx.settings.updateRouter({ retryBackoffMs: 10, retryBackoffMaxMs: 20, healthCheckIntervalSec: 0, autoSyncModels: false });
  const app = await buildApp(ctx);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  let cookie = '';
  if (opts.createAdmin !== false) {
    const res = await app.inject({ method: 'POST', url: `${config.basePath}/api/auth/login`, headers: { 'x-arshia-csrf': '1' }, payload: { username: ADMIN_USER, password: ADMIN_PASS } });
    const set = res.headers['set-cookie'];
    cookie = (Array.isArray(set) ? set[0] : String(set)).split(';')[0];
  }

  const t: TestApp = {
    app,
    ctx,
    dataDir,
    baseUrl,
    cookie,
    async admin(method, url, body) {
      const res = await app.inject({ method: method as any, url, headers: { cookie: t.cookie, 'x-arshia-csrf': '1' }, payload: body as any });
      let json: any = null;
      try {
        json = res.json();
      } catch {
        json = res.body;
      }
      return { status: res.statusCode, json };
    },
    async close(o) {
      await app.close();
      await ctx.close();
      if (!o?.keepData) fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
  return t;
}

export async function addProvider(t: TestApp, name: string, baseUrl: string, keys: string[], extra: Record<string, unknown> = {}) {
  const res = await t.admin('POST', '/api/admin/providers', { name, adapter: 'openai-compatible', baseUrl, ...extra });
  if (res.status !== 200) throw new Error(`addProvider failed: ${res.status} ${JSON.stringify(res.json)}`);
  const id = res.json.id as number;
  for (const k of keys) {
    const r = await t.admin('POST', `/api/admin/providers/${id}/keys`, { label: k, key: k });
    if (r.status !== 200) throw new Error(`addKey failed ${JSON.stringify(r.json)}`);
  }
  return id;
}

export async function addModel(t: TestApp, providerId: number, upstreamId: string, extra: Record<string, unknown> = {}) {
  const res = await t.admin('POST', '/api/admin/models', { providerId, upstreamId, ...extra });
  if (res.status !== 200) throw new Error(`addModel failed: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
}

export async function createKey(t: TestApp, extra: Record<string, unknown> = {}) {
  const res = await t.admin('POST', '/api/admin/api-keys', { name: 'test', ...extra });
  if (res.status !== 200) throw new Error(`createKey failed ${JSON.stringify(res.json)}`);
  return res.json as { id: number; secret: string };
}

export async function chat(t: TestApp, key: string, body: Record<string, unknown>) {
  const res = await fetch(`${t.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...body })
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* stream */
  }
  return { status: res.status, headers: res.headers, text, json };
}

export function parseSse(text: string): any[] {
  return text
    .split('\n\n')
    .map((b) => b.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'))
    .filter(Boolean)
    .map((d) => (d === '[DONE]' ? '[DONE]' : JSON.parse(d)));
}
