import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareVersions, isNewer, normalizeVersion } from '../../server/src/update/version.js';
import { readZip, unsafeEntryName, UpdateError } from '../../server/src/update/zip.js';
import { validatePackage } from '../../server/src/update/package.js';
import { downloadAsset, fetchLatestRelease, parseRelease } from '../../server/src/update/github.js';
import {
  backupAppFiles,
  listBackups,
  newBackupId,
  pruneBackups,
  restoreAppFromBackup,
  restoreDbFromBackup,
  swapIntoApp,
  updatePaths,
  writeBackupMeta,
  writeStaging
} from '../../server/src/update/files.js';
import { fakeRelease, makeZip, startMockGithub, type MockGithub } from '../helpers/updateFixtures.js';
import { shouldSupervise } from '../../server/src/update/supervisor.js';
import { parseDotEnv } from '../../server/src/runtime.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as UpdateError).code;
  }
  return 'no-error';
};

describe('version compare', () => {
  it('orders semantic versions', () => {
    expect(compareVersions('1.3.0', '1.2.1')).toBe(1);
    expect(compareVersions('v1.2.1', '1.2.1')).toBe(0);
    expect(compareVersions('1.2.10', '1.2.9')).toBe(1);
    expect(compareVersions('2.0.0', '10.0.0')).toBe(-1);
    expect(compareVersions('1.3.0', '1.3.0-rc.1')).toBe(1);
    expect(compareVersions('1.3.0-rc.2', '1.3.0-rc.10')).toBe(-1);
    expect(compareVersions('1.3.0-alpha', '1.3.0-1')).toBe(1);
    expect(isNewer('1.3.0', '1.2.1')).toBe(true);
    expect(isNewer('1.2.1', '1.2.1')).toBe(false);
    expect(isNewer('garbage', '1.0.0')).toBe(false);
    expect(normalizeVersion('v1.3.0')).toBe('1.3.0');
    expect(normalizeVersion('1.3')).toBeNull();
    expect(normalizeVersion('01.2.3')).toBeNull();
    expect(() => compareVersions('x', '1.0.0')).toThrow();
  });
});

describe('zip reader', () => {
  it('reads stored and deflated entries from our own writer', () => {
    const files = readZip(makeZip([{ name: 'a.txt', data: 'hello', method: 0 }, { name: 'dir/', data: '' }, { name: 'dir/b.txt', data: 'x'.repeat(5000) }]));
    expect([...files.keys()]).toEqual(['a.txt', 'dir/b.txt']);
    expect(files.get('dir/b.txt')!.toString()).toBe('x'.repeat(5000));
  });

  it('reads yazl archives (data descriptors, like the release build)', async () => {
    const z = new yazl.ZipFile();
    z.addBuffer(Buffer.from('one'), 'index.js');
    z.addBuffer(Buffer.from('two'.repeat(100)), 'public/x.js');
    z.end();
    const chunks: Buffer[] = [];
    for await (const c of z.outputStream as any) chunks.push(c);
    const files = readZip(Buffer.concat(chunks));
    expect(files.get('index.js')!.toString()).toBe('one');
    expect(files.get('public/x.js')!.length).toBe(300);
  });

  it('rejects zip-slip, absolute, drive, backslash and NUL names', () => {
    for (const n of ['../evil.js', 'a/../../evil', '/etc/passwd', 'C:/x', 'a\\b', 'a\0b', './x', 'a//b']) {
      expect(unsafeEntryName(n), n).not.toBeNull();
      expect(code(() => readZip(makeZip([{ name: n, data: 'x' }])))).toBe('zip_unsafe');
    }
    expect(unsafeEntryName('public/assets/a.js')).toBeNull();
  });

  it('rejects symlinks, encryption, bad CRC, duplicates, truncation and junk', () => {
    expect(code(() => readZip(makeZip([{ name: 'link', data: '/etc/passwd', symlink: true }])))).toBe('zip_unsafe');
    expect(code(() => readZip(makeZip([{ name: 'a', data: 'x', encrypted: true }])))).toBe('zip_invalid');
    expect(code(() => readZip(makeZip([{ name: 'a', data: 'xyz', badCrc: true }])))).toBe('zip_invalid');
    expect(code(() => readZip(makeZip([{ name: 'a', data: '1' }, { name: 'A', data: '2' }])))).toBe('zip_invalid');
    const good = makeZip([{ name: 'a', data: 'x'.repeat(1000) }]);
    expect(code(() => readZip(good.subarray(0, good.length - 30)))).toBe('zip_invalid');
    expect(code(() => readZip(Buffer.from('not a zip at all, just text padding padding')))).toBe('zip_invalid');
    expect(code(() => readZip(makeZip([{ name: 'a', data: 'x' }]), { maxEntries: 10, maxEntryBytes: 10, maxTotalBytes: 0 }))).toBe('zip_invalid');
  });
});

describe('package validation', () => {
  const v = (buf: Buffer, opts: Partial<Parameters<typeof validatePackage>[1]> = {}) => validatePackage(readZip(buf), { currentVersion: '1.2.1', ...opts });

  it('accepts a newer ArshiaRouter release', () => {
    const p = v(fakeRelease('1.3.0'));
    expect(p.version).toBe('1.3.0');
    expect(p.topLevel).toEqual(['README-INSTALL.md', 'index.js', 'package.json', 'public', 'sql-wasm.wasm']);
  });

  it('strips a single wrapper folder', () => {
    expect(v(fakeRelease('1.3.0', { prefix: 'ArshiaRouter-v1.3.0/' })).files.has('index.js')).toBe(true);
  });

  it('rejects wrong name, missing files, bad banner, broken JS and version mismatch', () => {
    expect(code(() => v(fakeRelease('1.3.0', { name: 'amyrax-panel' })))).toBe('package_wrong_name');
    expect(code(() => v(fakeRelease('1.3.0', { omit: ['sql-wasm.wasm'] })))).toBe('package_invalid');
    expect(code(() => v(makeZip([{ name: 'hello.txt', data: 'hi' }])))).toBe('package_invalid');
    expect(code(() => v(fakeRelease('1.3.0', { banner: 'ArshiaRouter v9.9.9' })))).toBe('version_mismatch');
    expect(code(() => v(fakeRelease('1.3.0', { body: 'function (' })))).toBe('package_invalid');
    expect(code(() => v(fakeRelease('1.3.0'), { expectedVersion: '1.4.0' }))).toBe('version_mismatch');
  });

  it('refuses same/older versions unless explicitly allowed', () => {
    expect(code(() => v(fakeRelease('1.2.1')))).toBe('same_version');
    expect(code(() => v(fakeRelease('1.0.0')))).toBe('older_version');
    expect(v(fakeRelease('1.0.0'), { allowDowngrade: true }).version).toBe('1.0.0');
  });

  it('never accepts data/, .env or node_modules in the package', () => {
    expect(code(() => v(fakeRelease('1.3.0', { extra: [{ name: 'data/arshiarouter.db', data: 'x' }] })))).toBe('package_protected');
    expect(code(() => v(fakeRelease('1.3.0', { extra: [{ name: '.env', data: 'A=1' }] })))).toBe('package_protected');
    expect(code(() => v(fakeRelease('1.3.0', { extra: [{ name: 'node_modules/x/index.js', data: '' }] })))).toBe('package_protected');
    expect(code(() => v(fakeRelease('1.3.0', { extra: [{ name: 'storage/x', data: '' }] }), { protectedNames: ['storage'] }))).toBe('package_protected');
    expect(v(fakeRelease('1.3.0', { extra: [{ name: '.env.example', data: 'A=' }] })).files.has('.env.example')).toBe(true);
  });
});

describe('GitHub release client (mock API)', () => {
  let gh: MockGithub;
  const zip = fakeRelease('1.3.0');
  beforeAll(async () => {
    gh = await startMockGithub('owner/repo', 'ghp_secret_1234');
    gh.setRelease('1.3.0', zip);
  });
  afterAll(() => gh.close());

  it('private repo without a token → clear "token required" error', async () => {
    const e = await fetchLatestRelease({ repo: 'owner/repo', apiBase: gh.url }).catch((x) => x);
    expect(e.code).toBe('github_token_required');
    expect(e.message).toContain('توکن');
    // the main repo is public: the message must not claim a token is always required
    expect(e.message).toContain('عمومی است و توکن لازم ندارد');
    expect(e.message).toContain('فورک خصوصی');
  });

  it('rate limit without a token mentions the 60/hour unauthenticated limit and that a token is optional', async () => {
    const { githubError } = await import('../../server/src/update/github.js');
    const res = { headers: new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' }) };
    const anon = githubError(403, false, 'owner/repo', res);
    expect(anon.code).toBe('github_rate_limited');
    expect(anon.message).toContain('۶۰ درخواست در ساعت');
    expect(anon.message).toContain('اختیاری');
    expect(githubError(403, true, 'owner/repo', res).message).not.toContain('۶۰');
  });

  it('wrong token → 401 message; valid token → release with asset, token sent as Bearer', async () => {
    const e = await fetchLatestRelease({ repo: 'owner/repo', apiBase: gh.url, token: 'ghp_wrong' }).catch((x) => x);
    expect(e.code).toBe('github_unauthorized');
    expect(e.message).not.toContain('ghp_wrong');
    gh.seen.length = 0;
    const r = await fetchLatestRelease({ repo: 'owner/repo', apiBase: gh.url, token: 'ghp_secret_1234' });
    expect(r.version).toBe('1.3.0');
    expect(r.asset?.name).toBe('ArshiaRouter-v1.3.0.zip');
    expect(r.asset?.digest).toMatch(/^sha256:/);
    expect(r.notes).toContain('تغییرات');
    expect(gh.seen[0].auth).toBe('Bearer ghp_secret_1234');
    expect(gh.seen[0].accept).toBe('application/vnd.github+json');
  });

  it('a token with no access to the repo (404) explains the needed permission', async () => {
    const e = await fetchLatestRelease({ repo: 'owner/other', apiBase: gh.url, token: 'ghp_secret_1234' }).catch((x) => x);
    expect(e.code).toBe('github_not_found');
    expect(e.message).toContain('Contents');
  });

  it('downloads the private asset via the API, without leaking the token to the storage redirect', async () => {
    const r = await fetchLatestRelease({ repo: 'owner/repo', apiBase: gh.url, token: 'ghp_secret_1234' });
    gh.seen.length = 0;
    const progress: number[] = [];
    const buf = await downloadAsset({ repo: 'owner/repo', apiBase: gh.url, token: 'ghp_secret_1234' }, r.asset!, { onProgress: (p) => progress.push(p.received) });
    expect(buf.equals(zip)).toBe(true);
    expect(progress.at(-1)).toBe(zip.length);
    const api = gh.seen.find((s) => s.path.includes('/releases/assets/1'))!;
    const storage = gh.seen.find((s) => s.path.startsWith('/storage/'))!;
    expect(api.accept).toBe('application/octet-stream');
    expect(api.auth).toBe('Bearer ghp_secret_1234');
    expect(storage.auth).toBeNull();
  });

  it('rejects digest mismatch, size mismatch and oversize downloads', async () => {
    const opts = { repo: 'owner/repo', apiBase: gh.url, token: 'ghp_secret_1234' };
    const base = (await fetchLatestRelease(opts)).asset!;
    expect((await downloadAsset(opts, { ...base, digest: 'sha256:' + '0'.repeat(64) }).catch((x) => x)).code).toBe('digest_mismatch');
    expect((await downloadAsset(opts, { ...base, size: base.size + 5 }).catch((x) => x)).code).toBe('download_incomplete');
    expect((await downloadAsset(opts, base, { maxBytes: 100 }).catch((x) => x)).code).toBe('too_large');
  });

  it('network failure → Persian network error', async () => {
    const e = await fetchLatestRelease({ repo: 'owner/repo', apiBase: 'http://127.0.0.1:1' }).catch((x) => x);
    expect(e.code).toBe('network');
  });

  it('parses releases defensively', async () => {
    expect(() => parseRelease({ tag_name: 'latest' }, 'o/r')).toThrow();
    expect(parseRelease({ tag_name: 'v1.4.0', assets: [] }, 'o/r').asset).toBeNull();
    await expect(fetchLatestRelease({ repo: 'bad repo name' })).rejects.toMatchObject({ code: 'bad_repo' });
  });
});

describe('backup, atomic swap and rollback on disk', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-upd-'));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const setupApp = (name: string) => {
    const app = path.join(root, name);
    fs.mkdirSync(path.join(app, 'public', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(app, 'data'), { recursive: true });
    fs.writeFileSync(path.join(app, 'index.js'), '/*! ArshiaRouter v1.2.1 */');
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'arshiarouter', version: '1.2.1' }));
    fs.writeFileSync(path.join(app, 'public', 'index.html'), 'old');
    fs.writeFileSync(path.join(app, 'public', 'assets', 'old-only.js'), 'old');
    fs.writeFileSync(path.join(app, 'sql-wasm.wasm'), 'oldwasm');
    fs.writeFileSync(path.join(app, '.env'), 'PORT=1234\nSECRET=keep-me\n');
    fs.writeFileSync(path.join(app, 'data', 'arshiarouter.db'), 'DB-CONTENT');
    fs.writeFileSync(path.join(app, 'data', 'secret.key'), 'KEY');
    fs.writeFileSync(path.join(app, 'my-notes.txt'), 'user file');
    return updatePaths(app, path.join(app, 'data'));
  };

  it('swaps files in, leaves data/, .env and unknown user files intact, and rolls back', () => {
    const p = setupApp('app1');
    const pkg = validatePackage(readZip(fakeRelease('1.3.0')), { currentVersion: '1.2.1' });
    const id = newBackupId('1.2.1');
    const dir = path.join(p.backupsDir, id);
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(p.dataDir, 'arshiarouter.db'), path.join(dir, 'data', 'arshiarouter.db'));
    const app = backupAppFiles(p, dir, pkg.topLevel);
    expect(app.sort()).toEqual(['index.js', 'package.json', 'public', 'sql-wasm.wasm']);
    writeBackupMeta(dir, { schema: 1, id, fromVersion: '1.2.1', toVersion: '1.3.0', createdAt: Date.now(), reason: 'update', app, db: 'arshiarouter.db' });

    swapIntoApp(p, writeStaging(p, pkg.files));
    const read = (f: string) => fs.readFileSync(path.join(p.appDir, f), 'utf8');
    expect(read('index.js')).toContain('ArshiaRouter v1.3.0');
    expect(read('public/index.html')).toContain('v1.3.0');
    expect(fs.existsSync(path.join(p.appDir, 'public/assets/old-only.js'))).toBe(false); // whole folder swapped
    expect(read('.env')).toBe('PORT=1234\nSECRET=keep-me\n');
    expect(read('data/arshiarouter.db')).toBe('DB-CONTENT');
    expect(read('data/secret.key')).toBe('KEY');
    expect(read('my-notes.txt')).toBe('user file');
    expect(fs.readdirSync(p.appDir).filter((n) => n.startsWith('.arshia-update'))).toEqual([]);

    const backups = listBackups(p);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ id, fromVersion: '1.2.1', toVersion: '1.3.0', hasApp: true, db: 'arshiarouter.db' });

    // database changes after the update survive an app-only rollback
    fs.writeFileSync(path.join(p.dataDir, 'arshiarouter.db'), 'DB-NEWER');
    restoreAppFromBackup(p, id);
    expect(read('index.js')).toBe('/*! ArshiaRouter v1.2.1 */');
    expect(read('public/assets/old-only.js')).toBe('old');
    expect(read('data/arshiarouter.db')).toBe('DB-NEWER');
    expect(read('.env')).toContain('keep-me');

    // CLI --with-data path
    fs.writeFileSync(path.join(p.dataDir, 'arshiarouter.db-wal'), 'stale');
    restoreDbFromBackup(p, id, path.join(p.dataDir, 'arshiarouter.db'));
    expect(read('data/arshiarouter.db')).toBe('DB-CONTENT');
    expect(fs.existsSync(path.join(p.dataDir, 'arshiarouter.db-wal'))).toBe(false);
  });

  it('rejects path traversal in backup ids and keeps only the newest backups', () => {
    const p = setupApp('app2');
    expect(() => restoreAppFromBackup(p, '../../etc')).toThrow();
    for (let i = 0; i < 5; i++) {
      const id = `update-1.0.${i}-x${i}`;
      const dir = path.join(p.backupsDir, id);
      fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
      writeBackupMeta(dir, { schema: 1, id, fromVersion: `1.0.${i}`, toVersion: '9.9.9', createdAt: 1000 + i, reason: 'update', app: [], db: null });
    }
    const removed = pruneBackups(p, 3);
    expect(removed.sort()).toEqual(['update-1.0.0-x0', 'update-1.0.1-x1']);
    expect(listBackups(p).map((b) => b.id)).toEqual(['update-1.0.4-x4', 'update-1.0.3-x3', 'update-1.0.2-x2']);
  });
});

describe('supervisor decision', () => {
  const argv = ['node', '/app/index.js'];
  it('is off in dev unless forced, honours env over .env, and never forks under Passenger / socket PORT', () => {
    expect(shouldSupervise({}, argv, {})).toBe(false); // not the release bundle
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1' }, argv, {})).toBe(true);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1', ARSHIA_SUPERVISED: '1' }, argv, {})).toBe(false);
    expect(shouldSupervise({}, argv, { ARSHIA_SUPERVISOR: '1' })).toBe(true);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '0' }, argv, { ARSHIA_SUPERVISOR: '1' })).toBe(false);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1' }, [...argv, '--no-supervisor'], {})).toBe(false);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1', PASSENGER_APP_ENV: 'production' }, argv, {})).toBe(false);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1', PORT: '/tmp/passenger.sock' }, argv, {})).toBe(false);
    expect(shouldSupervise({ ARSHIA_SUPERVISOR: '1', PORT: '3000' }, argv, {})).toBe(true);
  });

  it('parses .env without touching process.env', () => {
    expect(parseDotEnv('# c\nA=1\nexport B="two words"\nC=x # comment\nbad line')).toEqual({ A: '1', B: 'two words', C: 'x' });
  });
});
