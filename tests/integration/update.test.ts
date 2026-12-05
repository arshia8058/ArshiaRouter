import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/testApp.js';
import { fakeRelease, makeZip, startMockGithub, type MockGithub } from '../helpers/updateFixtures.js';
import { UpdateService } from '../../server/src/update/service.js';
import { readState } from '../../server/src/update/files.js';

const TOKEN = 'github_pat_TEST_abcdef123456';

function makeAppDir(version: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-appdir-'));
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), `/*! ArshiaRouter v${version} | MIT */\n"use strict";`);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'arshiarouter', version }));
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), `old ${version}`);
  fs.writeFileSync(path.join(dir, 'sql-wasm.wasm'), 'wasm');
  fs.writeFileSync(path.join(dir, '.env'), 'MY_SETTING=keep\n');
  return dir;
}

async function waitFor<T>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`timeout; last value ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 50));
    v = await fn();
  }
  return v;
}

describe('in-panel updater API', () => {
  let gh: MockGithub;
  let t: TestApp;
  let appDir: string;
  let restarts = 0;
  const oldEnv = { ...process.env };

  beforeAll(async () => {
    gh = await startMockGithub('arshia8058/ArshiaRouter', TOKEN);
    gh.setRelease('1.3.0', fakeRelease('1.3.0'));
  });
  afterAll(() => gh.close());

  beforeEach(async () => {
    process.env.UPDATE_API_BASE = gh.url;
    delete process.env.UPDATE_REPO;
    delete process.env.UPDATE_GITHUB_TOKEN;
    appDir = makeAppDir('1.2.1');
    t = await createTestApp({ config: { appDir, selfUpdate: true, version: '1.2.1' } });
    // the data dir of the test app lives outside appDir; mirror the real layout by checking it stays untouched
    restarts = 0;
    t.ctx.updates.setRestartHandler(() => restarts++);
  });
  afterEach(async () => {
    await t.close();
    fs.rmSync(appDir, { recursive: true, force: true });
    process.env = { ...oldEnv };
  });

  it('requires a session and the CSRF header', async () => {
    const anon = await t.app.inject({ method: 'GET', url: '/api/admin/update/status' });
    expect(anon.statusCode).toBe(401);
    const noCsrf = await t.app.inject({ method: 'POST', url: '/api/admin/update/check', headers: { cookie: t.cookie } });
    expect(noCsrf.statusCode).toBe(403);
    const upload = await t.app.inject({ method: 'POST', url: '/api/admin/update/upload', headers: { 'content-type': 'application/zip' }, payload: fakeRelease('1.3.0') });
    expect(upload.statusCode).toBe(401);
  });

  it('stores the token encrypted, never returns it, and explains 404 for the private repo without it', async () => {
    let s = await t.admin('GET', '/api/admin/update/status');
    expect(s.json).toMatchObject({ current: '1.2.1', enabled: true, reason: null, config: { repo: 'arshia8058/ArshiaRouter', repoSource: 'default', tokenSet: false, autoCheck: true } });

    const c = await t.admin('POST', '/api/admin/update/check');
    expect(c.status).toBe(502);
    expect(c.json.code).toBe('github_token_required');
    expect(c.json.error).toContain('توکن');

    const put = await t.admin('PUT', '/api/admin/update/config', { token: TOKEN });
    expect(put.status).toBe(200);
    expect(JSON.stringify(put.json)).not.toContain(TOKEN);
    s = await t.admin('GET', '/api/admin/update/status');
    expect(s.json.config).toMatchObject({ tokenSet: true, tokenSource: 'saved', tokenHint: '…3456' });
    expect(JSON.stringify(s.json)).not.toContain(TOKEN);
    const raw = (t.ctx.db.prepare("SELECT value FROM settings WHERE key = 'state:update.config'").get() as any).value as string;
    expect(raw).not.toContain(TOKEN);
    t.ctx.logs.flush();
    expect(JSON.stringify(t.ctx.db.prepare('SELECT message, meta FROM events').all())).not.toContain(TOKEN);

    const ok = await t.admin('POST', '/api/admin/update/check');
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ newer: true, installable: true, latest: { version: '1.3.0', asset: { name: 'ArshiaRouter-v1.3.0.zip' } } });
    expect(gh.seen.some((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);

    const ov = await t.admin('GET', '/api/admin/overview');
    expect(ov.json.update).toEqual({ available: true, latest: '1.3.0' });

    // invalid repo name and token removal
    expect((await t.admin('PUT', '/api/admin/update/config', { repo: 'not a repo' })).status).toBe(400);
    await t.admin('PUT', '/api/admin/update/config', { token: '' });
    expect((await t.admin('GET', '/api/admin/update/status')).json.config.tokenSet).toBe(false);
  });

  it('env overrides (UPDATE_REPO / UPDATE_GITHUB_TOKEN) win over saved values', async () => {
    process.env.UPDATE_REPO = 'arshia8058/ArshiaRouter';
    process.env.UPDATE_GITHUB_TOKEN = TOKEN;
    await t.admin('PUT', '/api/admin/update/config', { repo: 'someone/else' });
    const s = await t.admin('GET', '/api/admin/update/status');
    expect(s.json.config).toMatchObject({ repo: 'arshia8058/ArshiaRouter', repoSource: 'env', tokenSource: 'env', tokenSet: true });
    expect((await t.admin('POST', '/api/admin/update/check')).json.latest.version).toBe('1.3.0');
  });

  it('installs from GitHub: backup, swap, data/.env untouched, restart requested, success recorded on next boot', async () => {
    await t.admin('PUT', '/api/admin/update/config', { token: TOKEN });
    await t.admin('POST', '/api/admin/update/check');
    await t.admin('POST', '/api/admin/providers', { name: 'keep-me', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1' });

    const r = await t.admin('POST', '/api/admin/update/install', { version: '1.3.0' });
    expect(r.status).toBe(200);
    expect(r.json.job.phase).toBe('downloading');
    const again = await t.admin('POST', '/api/admin/update/install', { version: '1.3.0' });
    expect([409, 200]).toContain(again.status); // busy while the first job runs

    const done = await waitFor(() => t.admin('GET', '/api/admin/update/status'), (s) => ['restarting', 'failed'].includes(s.json.job?.phase));
    expect(done.json.job.error).toBeNull();
    expect(done.json.job.phase).toBe('restarting');
    await waitFor(() => restarts, (n) => n === 1, 3000);

    expect(fs.readFileSync(path.join(appDir, 'index.js'), 'utf8')).toContain('ArshiaRouter v1.3.0');
    expect(fs.readFileSync(path.join(appDir, 'public', 'index.html'), 'utf8')).toContain('v1.3.0');
    expect(fs.readFileSync(path.join(appDir, '.env'), 'utf8')).toBe('MY_SETTING=keep\n');
    t.ctx.db.flush();
    expect(fs.statSync(t.ctx.dbFile).size).toBeGreaterThan(0);

    const st = readState(t.ctx.updates.paths);
    expect(st.pending).toMatchObject({ fromVersion: '1.2.1', toVersion: '1.3.0', source: 'github' });
    const backups = done.json.backups;
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ fromVersion: '1.2.1', toVersion: '1.3.0', hasDb: true, canRollback: true });
    const bdir = path.join(t.dataDir, 'backups', backups[0].id);
    expect(fs.readFileSync(path.join(bdir, 'app', 'index.js'), 'utf8')).toContain('v1.2.1');
    expect(fs.existsSync(path.join(bdir, 'app', '.env'))).toBe(false);
    expect(fs.statSync(path.join(bdir, 'data', 'arshiarouter.db')).size).toBeGreaterThan(0);

    // the backup DB is a real, readable copy containing the provider
    const { openDatabase } = await import('../../server/src/db/database.js');
    const copy = await openDatabase(path.join(bdir, 'data', 'arshiarouter.db'), { driver: t.ctx.db.driver });
    expect((copy.prepare('SELECT name FROM providers').all() as any[]).map((x) => x.name)).toContain('keep-me');
    copy.close();

    // next boot as 1.3.0 records the result
    const next = new UpdateService({ version: '1.3.0', appDir, dataDir: t.dataDir, dbFile: t.ctx.dbFile, enabled: true, db: t.ctx.db, box: t.ctx.box, logs: t.ctx.logs, settings: t.ctx.settings });
    expect(next.onBoot()).toMatchObject({ ok: true, fromVersion: '1.2.1', toVersion: '1.3.0' });
    expect(readState(next.paths).pending).toBeNull();
    expect(next.status().lastResult?.ok).toBe(true);
  });

  it('upload: validates synchronously (older/zip-slip/wrong package) and installs with force for reinstall', async () => {
    const up = (buf: Buffer, q = '') => t.app.inject({ method: 'POST', url: `/api/admin/update/upload${q}`, headers: { cookie: t.cookie, 'x-arshia-csrf': '1', 'content-type': 'application/zip' }, payload: buf });
    let r = await up(fakeRelease('1.0.0'));
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('older_version');
    r = await up(makeZip([{ name: '../../evil.js', data: 'x' }]));
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe('zip_unsafe');
    r = await up(fakeRelease('2.0.0', { name: 'something-else' }));
    expect(r.json().code).toBe('package_wrong_name');
    r = await up(fakeRelease('2.0.0', { extra: [{ name: 'data/arshiarouter.db', data: 'evil' }] }));
    expect(r.json().code).toBe('package_protected');
    expect(fs.readFileSync(path.join(appDir, 'index.js'), 'utf8')).toContain('v1.2.1');

    r = await up(fakeRelease('1.2.1'), '?force=1');
    expect(r.statusCode).toBe(200);
    const done = await waitFor(() => t.admin('GET', '/api/admin/update/status'), (s) => ['restarting', 'failed'].includes(s.json.job?.phase));
    expect(done.json.job).toMatchObject({ phase: 'restarting', source: 'upload', version: '1.2.1' });
  });

  it('rollback button restores the previous app files and restarts', async () => {
    const up = (buf: Buffer) => t.app.inject({ method: 'POST', url: '/api/admin/update/upload', headers: { cookie: t.cookie, 'x-arshia-csrf': '1', 'content-type': 'application/zip' }, payload: buf });
    expect((await up(fakeRelease('1.3.0'))).statusCode).toBe(200);
    const s1 = await waitFor(() => t.admin('GET', '/api/admin/update/status'), (s) => s.json.job?.phase === 'restarting');
    await waitFor(() => restarts, (n) => n === 1, 3000);
    expect(fs.readFileSync(path.join(appDir, 'index.js'), 'utf8')).toContain('v1.3.0');

    // pretend we restarted as 1.3.0
    const svc = new UpdateService({ version: '1.3.0', appDir, dataDir: t.dataDir, dbFile: t.ctx.dbFile, enabled: true, db: t.ctx.db, box: t.ctx.box, logs: t.ctx.logs, settings: t.ctx.settings });
    svc.onBoot();
    let restarted = 0;
    svc.setRestartHandler(() => restarted++);
    expect(() => svc.startRollback('../../x')).toThrow();
    svc.startRollback(s1.json.backups[0].id);
    await waitFor(() => svc.status().job?.phase, (p) => p === 'restarting' || p === 'failed');
    expect(svc.status().job?.error).toBeNull();
    await waitFor(() => restarted, (n) => n === 1, 3000);
    expect(fs.readFileSync(path.join(appDir, 'index.js'), 'utf8')).toContain('v1.2.1');
    expect(fs.readFileSync(path.join(appDir, '.env'), 'utf8')).toBe('MY_SETTING=keep\n');
    expect(readState(svc.paths).pending).toMatchObject({ fromVersion: '1.3.0', toVersion: '1.2.1', source: 'rollback' });
    // the rollback itself made a backup of 1.3.0, so it can be undone
    expect(svc.status().backups.some((b) => b.fromVersion === '1.3.0' && b.canRollback)).toBe(true);
  });

  it('rate-limits install attempts', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await t.admin('POST', '/api/admin/update/install', {})).status);
    expect(codes.slice(0, 6).every((c) => c === 409)).toBe(true); // nothing checked yet
    expect(codes.slice(6)).toEqual([429, 429]);
  });

  it('is disabled outside the release bundle', async () => {
    const t2 = await createTestApp({ config: { selfUpdate: false } });
    try {
      const s = await t2.admin('GET', '/api/admin/update/status');
      expect(s.json.enabled).toBe(false);
      expect(s.json.reason).toContain('ZIP');
      const r = await t2.app.inject({ method: 'POST', url: '/api/admin/update/upload', headers: { cookie: t2.cookie, 'x-arshia-csrf': '1', 'content-type': 'application/zip' }, payload: fakeRelease('1.3.0') });
      expect(r.statusCode).toBe(409);
    } finally {
      await t2.close();
    }
  });
});
