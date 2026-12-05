#!/usr/bin/env node
/**
 * End-to-end test of the in-panel updater with real release ZIPs and real processes:
 *
 *  1. builds a "next" release (patch+1) and a deliberately broken one (patch+2) next to the current release ZIP
 *  2. serves them from a mock private GitHub API (404 without the token, asset via 302 to a storage host)
 *  3. supervised mode (default `node index.js`): install next from the admin API → supervisor respawns it →
 *     version changes, parent PID unchanged, data/.env preserved, backup created
 *  4. broken release → new child crashes → supervisor restores the previous files automatically
 *  5. rollback button → back to the original version
 *  6. ARSHIA_SUPERVISOR=0: install → process exits with code 0 (host restart) → start again → new version
 *  7. `node index.js --rollback` CLI → previous version starts again
 *
 *   npm run package && node scripts/e2e-update.mjs [--zip release/ArshiaRouter-vX.zip]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import yazl from 'yazl';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const cur = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const curZip = path.resolve(arg('--zip', path.join(root, 'release', `ArshiaRouter-v${cur}.zip`)));
const [ma, mi, pa] = cur.split('-')[0].split('.').map(Number);
const next = `${ma}.${mi}.${pa + 1}`;
const broken = `${ma}.${mi}.${pa + 2}`;
const REPO = 'arshia8058/ArshiaRouter';
const TOKEN = 'github_pat_E2E_' + crypto.randomBytes(8).toString('hex');
const USER = 'admin';
const PASS = 'E2e-Update-Pass-123!';

const ok = (m) => console.log(`  ✓ ${m}`);
const step = (m) => console.log(`\n▶ ${m}`);
function assert(c, m) {
  if (!c) throw new Error(`ASSERT FAILED: ${m}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-e2e-update-'));

// ---------------------------------------------------------------- packages
step('building test packages');
assert(fs.existsSync(curZip), `current release zip missing: ${curZip} (run npm run package)`);
const outDir = path.join(tmp, 'pkgs');
execFileSync(process.execPath, [path.join(root, 'scripts', 'package.mjs'), '--skip-web'], { cwd: root, env: { ...process.env, ARSHIA_PACKAGE_VERSION: next, ARSHIA_PACKAGE_OUT: outDir }, stdio: 'pipe' });
const nextZip = path.join(outDir, `ArshiaRouter-v${next}.zip`);
assert(fs.existsSync(nextZip), 'next zip built');
// broken: same files, but index.js throws at startup (valid syntax, right banner and version)
const brokenZip = path.join(outDir, `ArshiaRouter-v${broken}.zip`);
{
  const stage = path.join(outDir, 'stage');
  fs.writeFileSync(path.join(stage, 'index.js'), `/*! ArshiaRouter v${broken} | MIT */\n"use strict";throw new Error("e2e: deliberately broken build");\n`);
  const pkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ ...pkg, version: broken }, null, 2));
  const z = new yazl.ZipFile();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else z.addFile(abs, path.relative(stage, abs).split(path.sep).join('/'));
    }
  })(stage);
  z.end();
  await new Promise((r, j) => z.outputStream.pipe(fs.createWriteStream(brokenZip)).on('close', r).on('error', j));
}
ok(`current v${cur}, next v${next}, broken v${broken}`);

// ---------------------------------------------------------------- mock GitHub
let release = null;
let asset = null;
const seen = [];
const gh = http.createServer((req, res) => {
  const auth = req.headers.authorization ?? null;
  seen.push({ url: req.url, auth });
  const json = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/storage/')) {
    if (auth) return json(400, { message: 'Only one auth mechanism allowed' });
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(asset.length) });
    return res.end(asset);
  }
  if (auth !== `Bearer ${TOKEN}`) return json(auth ? 401 : 404, { message: auth ? 'Bad credentials' : 'Not Found' });
  if (req.url === `/repos/${REPO}/releases/latest`) return json(200, release);
  if (req.url === `/repos/${REPO}/releases/assets/7`) {
    res.writeHead(302, { location: `${ghStorage}/storage/a.zip?X-Amz-Signature=e2e` });
    return res.end();
  }
  json(404, { message: 'Not Found' });
});
await new Promise((r) => gh.listen(0, r));
const ghPort = gh.address().port;
const ghApi = `http://127.0.0.1:${ghPort}`;
const ghStorage = `http://localhost:${ghPort}`;
function publish(version, zipFile) {
  asset = fs.readFileSync(zipFile);
  release = {
    tag_name: `v${version}`,
    name: `ArshiaRouter v${version}`,
    body: `e2e release ${version}`,
    draft: false,
    prerelease: false,
    published_at: new Date().toISOString(),
    html_url: `https://github.com/${REPO}/releases/tag/v${version}`,
    assets: [
      {
        name: `ArshiaRouter-v${version}.zip`,
        state: 'uploaded',
        size: asset.length,
        digest: 'sha256:' + crypto.createHash('sha256').update(asset).digest('hex'),
        url: `${ghApi}/repos/${REPO}/releases/assets/7`,
        browser_download_url: `https://github.com/${REPO}/releases/download/v${version}/ArshiaRouter-v${version}.zip`
      }
    ]
  };
}

// ---------------------------------------------------------------- app helpers
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const appDir = path.join(tmp, 'app');
fs.mkdirSync(appDir);
execFileSync('unzip', ['-q', curZip, '-d', appDir]);
fs.writeFileSync(path.join(appDir, '.env'), '# my settings\nE2E_MARKER=keep-me\n');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let proc = null;
let procExit = null;
let output = '';

function start(extraEnv = {}, extraArgs = []) {
  output = '';
  procExit = null;
  proc = spawn(process.execPath, [path.join(appDir, 'index.js'), ...extraArgs], {
    cwd: tmp,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASS, UPDATE_API_BASE: ghApi, PUBLIC_URL: base, ARSHIA_UPDATE_TRIAL_MS: '30000', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  proc.stdout.on('data', (d) => (output += d));
  proc.stderr.on('data', (d) => (output += d));
  const me = proc;
  proc.on('exit', (code, signal) => {
    if (me === proc) procExit = { code, signal };
  });
  return proc;
}

async function req(method, url, body, cookie) {
  const res = await fetch(base + url, {
    method,
    headers: { 'x-arshia-csrf': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, headers: res.headers };
}

async function waitUp(version, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await req('GET', '/api/auth/status');
      if (r.status === 200 && (!version || r.json.version === version)) return r.json;
    } catch {
      /* down */
    }
    if (procExit && !version) break;
    await sleep(250);
  }
  throw new Error(`server did not come up${version ? ` as v${version}` : ''}\n--- output ---\n${output.slice(-3000)}`);
}

async function login() {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-arshia-csrf': '1' }, body: JSON.stringify({ username: USER, password: PASS }) });
  assert(r.ok, `login ${r.status}`);
  return r.headers.get('set-cookie').split(';')[0];
}

async function stop() {
  if (!proc || procExit) return;
  proc.kill('SIGTERM');
  const end = Date.now() + 20_000;
  while (!procExit && Date.now() < end) await sleep(100);
  assert(procExit, 'process stopped');
}

const childPids = (ppid) => {
  try {
    return execFileSync('pgrep', ['-P', String(ppid)]).toString().trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
const fileVersion = () => JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;

async function installAndWait(cookie, version) {
  await req('POST', '/api/admin/update/check', {}, cookie);
  const r = await req('POST', '/api/admin/update/install', { version }, cookie);
  assert(r.status === 200, `install accepted: ${r.status} ${JSON.stringify(r.json)}`);
}

let exitCode = 0;
try {
  // ------------------------------------------------------------ supervised
  step(`supervised: start v${cur}`);
  start();
  const st0 = await waitUp(cur);
  assert(st0.version === cur, 'running current');
  const parent = proc.pid;
  const kids0 = childPids(parent);
  assert(kids0.length === 1, `supervisor has one child (${kids0})`);
  ok(`supervisor pid ${parent}, server child pid ${kids0[0]}`);

  let cookie = await login();
  const prov = await req('POST', '/api/admin/providers', { name: 'e2e-keep', adapter: 'openai-compatible', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-e2e-0000000000000001' }, cookie);
  assert(prov.status === 200, 'provider created');
  const key = await req('POST', '/api/admin/api-keys', { name: 'e2e' }, cookie);
  assert(key.status === 200, 'api key created');

  publish(next, nextZip);
  let r = await req('POST', '/api/admin/update/check', {}, cookie);
  assert(r.status === 502 && r.json.code === 'github_token_required', `private repo without token → ${r.status} ${r.json?.code}`);
  ok('private repo without token → clear Persian "token required" error');
  r = await req('PUT', '/api/admin/update/config', { token: TOKEN }, cookie);
  assert(r.status === 200 && !JSON.stringify(r.json).includes(TOKEN), 'token saved, not echoed');
  r = await req('POST', '/api/admin/update/check', {}, cookie);
  assert(r.status === 200 && r.json.newer && r.json.latest.version === next, 'next version detected');
  assert(r.json.runtime.supervised === true, 'runtime reports supervised');
  ok(`check finds v${next} (runtime supervised=${r.json.runtime.supervised})`);

  step(`supervised: install v${next} from the admin API`);
  await installAndWait(cookie, next);
  const st1 = await waitUp(next, 90_000);
  assert(st1.version === next, 'new version running');
  assert(!procExit && proc.pid === parent, 'supervisor kept running');
  const kids1 = childPids(parent);
  assert(kids1.length === 1 && kids1[0] !== kids0[0], `new child process (${kids0} → ${kids1})`);
  assert(fileVersion() === next, 'files on disk are the new version');
  assert(fs.readFileSync(path.join(appDir, '.env'), 'utf8') === '# my settings\nE2E_MARKER=keep-me\n', '.env untouched');
  const provs = await req('GET', '/api/admin/providers', undefined, cookie);
  assert(provs.status === 200, `session survived the restart (${provs.status})`);
  assert(provs.json.some((p) => p.name === 'e2e-keep'), 'provider preserved');
  let s = (await req('GET', '/api/admin/update/status', undefined, cookie)).json;
  assert(s.lastResult?.ok === true && s.lastResult.toVersion === next, `lastResult ok (${JSON.stringify(s.lastResult)})`);
  assert(s.config.tokenSet === true, 'token still configured after update');
  const b1 = s.backups.find((b) => b.fromVersion === cur && b.toVersion === next);
  assert(b1 && b1.hasDb && b1.canRollback, 'backup with db + app');
  assert(fs.existsSync(path.join(appDir, 'data', 'backups', b1.id, 'data', 'arshiarouter.db')), 'db snapshot on disk');
  assert(seen.some((x) => x.url.startsWith('/storage/') && x.auth === null), 'storage download without Authorization');
  assert(!output.includes(TOKEN), 'token never printed');
  ok(`v${cur} → v${next}: same supervisor, new child, session + provider + .env preserved, backup ${b1.id}`);

  step(`supervised: broken v${broken} → automatic rollback`);
  publish(broken, brokenZip);
  await installAndWait(cookie, broken);
  // the broken child dies right away; the supervisor restores v next and starts it again
  await sleep(2000);
  const st2 = await waitUp(next, 90_000);
  assert(st2.version === next, 'back on previous version');
  assert(!procExit && proc.pid === parent, 'supervisor still alive');
  assert(fileVersion() === next, 'files restored');
  s = (await req('GET', '/api/admin/update/status', undefined, cookie)).json;
  assert(s.lastResult?.rolledBack === true && s.lastResult.ok === false, `rollback recorded (${JSON.stringify(s.lastResult)})`);
  assert(output.includes('deliberately broken build'), 'broken child really ran');
  ok(`broken v${broken} crashed → files of v${next} restored automatically: "${s.lastResult.message}"`);

  step(`panel rollback to v${cur}`);
  const back = s.backups.find((b) => b.fromVersion === cur && b.canRollback);
  r = await req('POST', '/api/admin/update/rollback', { backupId: back.id }, cookie);
  assert(r.status === 200, `rollback accepted ${r.status} ${JSON.stringify(r.json)}`);
  const st3 = await waitUp(cur, 90_000);
  assert(st3.version === cur && fileVersion() === cur, 'rolled back to current');
  const provs3 = await req('GET', '/api/admin/providers', undefined, cookie);
  assert(provs3.json.some((p) => p.name === 'e2e-keep'), 'provider still there');
  ok(`rollback button → v${cur} running, data preserved`);

  step('stop supervisor (SIGTERM)');
  const lastChild = childPids(parent)[0];
  await stop();
  await sleep(300);
  let childAlive = true;
  try {
    process.kill(lastChild, 0);
  } catch {
    childAlive = false;
  }
  assert(!childAlive, 'child stopped with the supervisor');
  ok(`supervisor exited (code ${procExit.code}) and took the server child down`);

  // ------------------------------------------------------------ unsupervised
  step(`ARSHIA_SUPERVISOR=0: install v${next} → process exits for the host to restart it`);
  publish(next, nextZip);
  start({ ARSHIA_SUPERVISOR: '0' });
  await waitUp(cur);
  assert(childPids(proc.pid).length === 0, 'no supervisor child');
  cookie = await login();
  s = (await req('POST', '/api/admin/update/check', {}, cookie)).json;
  assert(s.runtime.supervised === false, 'runtime reports unsupervised');
  await installAndWait(cookie, next);
  const end = Date.now() + 30_000;
  while (!procExit && Date.now() < end) await sleep(100);
  assert(procExit && procExit.code === 0, `process exited with code 0 (${JSON.stringify(procExit)})`);
  ok('process exited with code 0 after installing');
  start({ ARSHIA_SUPERVISOR: '0' });
  const st4 = await waitUp(next);
  assert(st4.version === next, 'manual start runs new version');
  cookie = await login();
  s = (await req('GET', '/api/admin/update/status', undefined, cookie)).json;
  assert(s.lastResult?.ok && s.lastResult.toVersion === next, 'success recorded after manual start');
  assert((await req('GET', '/api/admin/providers', undefined, cookie)).json.some((p) => p.name === 'e2e-keep'), 'provider preserved');
  ok(`started again by hand → v${next}, data preserved`);
  await stop();

  // ------------------------------------------------------------ CLI rollback
  step('node index.js --rollback');
  const out = execFileSync(process.execPath, [path.join(appDir, 'index.js'), '--rollback'], { cwd: tmp, env: { ...process.env } }).toString();
  assert(fileVersion() === cur, `CLI rolled files back to ${cur}\n${out}`);
  ok('CLI: ' + out.trim().split('\n').pop().replace(/^✓ /, ''));
  start({ ARSHIA_SUPERVISOR: '0' });
  const st5 = await waitUp(cur);
  assert(st5.version === cur, 'CLI rollback runs previous version');
  ok(`v${cur} starts after CLI rollback`);
  await stop();
  assert(fs.readFileSync(path.join(appDir, '.env'), 'utf8').includes('E2E_MARKER=keep-me'), '.env still untouched at the end');
  console.log('\nE2E update test passed.');
} catch (e) {
  exitCode = 1;
  console.error('\n✗', e.message);
  console.error('--- last server output ---\n' + output.slice(-4000));
} finally {
  try {
    if (proc && !procExit) proc.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  gh.close();
  if (!process.env.KEEP_TMP) fs.rmSync(tmp, { recursive: true, force: true });
  else console.log(`kept ${tmp}`);
}
process.exit(exitCode);
