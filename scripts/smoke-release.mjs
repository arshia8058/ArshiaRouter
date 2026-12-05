#!/usr/bin/env node
/**
 * End-to-end test of the release ZIP exactly as a user would run it:
 * unzip into an empty temp dir (no node_modules), run `node index.js` from ANOTHER cwd with PORT + BASE_PATH,
 * check the startup console (READY block with panel URL, never 0.0.0.0), do first-run setup with the token from data/setup-token.txt, add a mock provider, run streaming and
 * non-streaming chat calls, restart and confirm everything persisted, boot once Pterodactyl-style (only SERVER_PORT +
 * SERVER_IP set) and once on a unix socket PORT.
 *
 *   node scripts/smoke-release.mjs [--zip release/ArshiaRouter-vX.zip] [--expect-driver node|sqljs]
 *   NODE_BIN=/path/to/node20  selects the Node binary used to run the release (default: current node)
 *   DB_DRIVER=sqljs           forwarded to the app to force a driver
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const zip = path.resolve(arg('--zip', path.join(root, 'release', `ArshiaRouter-v${version}.zip`)));
const expectDriver = arg('--expect-driver', null);
const nodeBin = process.env.NODE_BIN || process.execPath;
const BASE = '/router';

const ok = (m) => console.log(`  ✓ ${m}`);
function assert(c, m) {
  if (!c) throw new Error(`ASSERT FAILED: ${m}`);
}

// ---- mock OpenAI-compatible upstream
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }));
    }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw || '{}');
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const piece of ['سلام', ' از', ' mock']) {
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 } })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({ id: 'c2', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } })
      );
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// ---- unzip into empty dir
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-release-'));
const otherCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-cwd-'));
execFileSync('unzip', ['-q', zip, '-d', dir]);
const listing = fs.readdirSync(dir).sort();
console.log(`zip: ${zip} (${(fs.statSync(zip).size / 1024).toFixed(0)} KB)`);
console.log(`node: ${execFileSync(nodeBin, ['-v']).toString().trim()}  extracted: ${listing.join(', ')}`);
assert(listing.includes('index.js') && listing.includes('public') && listing.includes('package.json'), 'zip root layout');
assert(!listing.includes('node_modules') && !listing.includes('data'), 'no node_modules / data in zip');
const relPkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
assert(relPkg.main === 'index.js' && Object.keys(relPkg.dependencies || {}).length === 0, 'package.json main + no deps');
ok('zip layout: index.js, public/, package.json (no dependencies), no data/, no node_modules');

let child = null;
let output = '';
async function start(env) {
  output = '';
  const fullEnv = { ...process.env, NODE_PATH: '', ...env };
  for (const k of ['PORT', 'SERVER_PORT', 'SERVER_IP', 'P_SERVER_IP', 'HOST', 'DOMAIN', 'PUBLIC_BASE_URL', 'FORCE_HOST']) if (!(k in env)) delete fullEnv[k];
  child = spawn(nodeBin, [path.join(dir, 'index.js')], { cwd: otherCwd, env: fullEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const t0 = Date.now();
  while (!/READY/.test(output) || !/└─+┘/.test(output)) {
    if (child.exitCode !== null) throw new Error(`app exited (${child.exitCode}):\n${output}`);
    if (Date.now() - t0 > 20000) throw new Error(`app did not start:\n${output}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await done;
  assert(child.exitCode === 0, `graceful exit code 0 (got ${child.exitCode})`);
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
let cookie = '';
async function req(method, p, body, headers = {}) {
  const res = await fetch(origin + p, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), 'x-arshia-csrf': '1', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, headers: res.headers };
}

try {
  const env = { PORT: String(port), BASE_PATH: BASE, HOST: '127.0.0.1', PUBLIC_IP_DISCOVERY: 'false' };
  await start(env);
  const driverLine = /DB:\s+(node:sqlite|sql\.js)/.exec(output)?.[1];
  assert(output.includes(`Port: ${port} (`) && output.includes('from PORT'), 'console says port + PORT env');
  assert(output.includes(`Local:     http://127.0.0.1:${port}${BASE}/`), 'console prints local URL with base path');
  assert(/آدرس پنل:\s+http:\/\/127\.0\.0\.1:\d+\/router\//.test(output) && output.includes('DOMAIN'), 'fallback panel URL + DOMAIN hint');
  assert(!output.includes('0.0.0.0'), 'never prints 0.0.0.0');
  console.log(`  · started; driver=${driverLine}`);
  if (expectDriver) assert((expectDriver === 'node' ? 'node:sqlite' : 'sql.js') === driverLine, `expected driver ${expectDriver}`);
  assert(fs.existsSync(path.join(dir, 'data')), 'data dir created next to index.js (not in cwd)');
  assert(!fs.existsSync(path.join(otherCwd, 'data')), 'nothing written to cwd');
  const tokenFile = path.join(dir, 'data', 'setup-token.txt');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  assert(output.includes(token), 'setup token printed to console');
  assert(output.includes(`Setup token: ${token}`) && output.includes('Setup URL:'), 'setup URL + token in READY block');
  ok(`data/ created next to index.js; setup token printed and saved (${path.relative(dir, tokenFile)})`);

  // panel under base path
  const redir = await req('GET', BASE);
  assert(redir.status === 301 && redir.headers.get('location') === `${BASE}/`, 'bare base redirects');
  const html = await req('GET', `${BASE}/`);
  assert(html.status === 200 && html.text.includes(`content="${BASE}/"`), 'index.html with injected base');
  const asset = /src="\.\/(assets\/[^"]+\.js)"/.exec(html.text)?.[1];
  assert(asset && (await req('GET', `${BASE}/${asset}`)).status === 200, 'panel JS asset served under base');
  const css = /href="\.\/(assets\/[^"]+\.css)"/.exec(html.text)?.[1];
  assert(css && (await req('GET', `${BASE}/${css}`)).status === 200, 'panel CSS asset served under base');
  ok(`panel served under ${BASE}/ (redirect, injected base, JS+CSS assets)`);

  // setup
  const st = await req('GET', `${BASE}/api/auth/status`);
  assert(st.json?.setupRequired === true, 'setup required');
  const setup = await req('POST', `${BASE}/api/auth/setup`, { username: 'admin', password: 'Smoke-Test-Pass-2026!', setupToken: token });
  assert(setup.status === 200, `setup ${setup.status} ${setup.text}`);
  assert(!fs.existsSync(tokenFile), 'setup token file removed after setup');
  ok('first-run setup with token; token file removed');

  assert((await req('PUT', `${BASE}/api/admin/settings`, { allowPrivateProviderUrls: true })).status === 200, 'allow private urls (mock on 127.0.0.1)');
  const prov = await req('POST', `${BASE}/api/admin/providers`, { name: 'mock', adapter: 'openai-compatible', baseUrl: mockUrl });
  assert(prov.status === 200, `provider ${prov.text}`);
  assert((await req('POST', `${BASE}/api/admin/providers/${prov.json.id}/keys`, { label: 'k1', key: 'sk-smoke-1234' })).status === 200, 'provider key');
  const model = await req('POST', `${BASE}/api/admin/models`, { providerId: prov.json.id, upstreamId: 'mock-model' });
  assert(model.status === 200, `model ${model.text}`);
  const key = await req('POST', `${BASE}/api/admin/api-keys`, { name: 'smoke' });
  assert(key.status === 200 && key.json.secret, 'api key');
  ok('mock provider + key + model + API key created');

  const auth = { authorization: `Bearer ${key.json.secret}` };
  const saveCookie = cookie;
  cookie = '';
  const nonStream = await req('POST', `${BASE}/v1/chat/completions`, { model: 'mock-model', messages: [{ role: 'user', content: 'ping' }] }, auth);
  assert(nonStream.status === 200 && nonStream.json?.choices?.[0]?.message?.content === 'pong', `non-stream ${nonStream.status} ${nonStream.text}`);
  const stream = await req('POST', `${BASE}/v1/chat/completions`, { model: 'mock-model', stream: true, messages: [{ role: 'user', content: 'ping' }] }, auth);
  const content = stream.text.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? '').join('');
  assert(stream.status === 200 && content === 'سلام از mock' && stream.text.includes('data: [DONE]'), `stream ${stream.status} ${stream.text.slice(0, 300)}`);
  const models = await req('GET', `${BASE}/v1/models`, undefined, auth);
  assert(models.status === 200 && models.json.data.some((m) => m.id === 'mock-model'), 'v1/models');
  cookie = saveCookie;
  ok('non-streaming + streaming chat completions and /v1/models through the gateway');

  await new Promise((r) => setTimeout(r, 1500)); // let the batched log writer flush
  await stop();
  ok('graceful stop (SIGTERM, exit 0)');

  // restart → persistence
  await start(env);
  const st2 = await req('GET', `${BASE}/api/auth/status`);
  assert(st2.json?.setupRequired === false, 'admin persisted');
  cookie = '';
  const login = await req('POST', `${BASE}/api/auth/login`, { username: 'admin', password: 'Smoke-Test-Pass-2026!' });
  assert(login.status === 200, 'login after restart');
  const provs = await req('GET', `${BASE}/api/admin/providers`);
  assert(provs.json.length === 1 && provs.json[0].name === 'mock', 'provider persisted');
  const reqs = await req('GET', `${BASE}/api/admin/requests?page=1&pageSize=25`);
  const n = reqs.json?.total ?? reqs.json?.items?.length;
  assert(n >= 2, `request logs persisted (${n})`);
  const again = await req('POST', `${BASE}/v1/chat/completions`, { model: 'mock-model', messages: [{ role: 'user', content: 'ping' }] }, { ...auth, cookie: '' });
  assert(again.status === 200, 'API key still valid after restart');
  const sys = await req('GET', `${BASE}/api/admin/system`);
  ok(`restart: admin, provider (key decrypts), API key and ${n} request logs persisted; system reports ${sys.json.dbDriver}, node ${sys.json.node}`);
  await stop();

  // Pterodactyl / Bot-Hosting: only SERVER_PORT + SERVER_IP, no PORT, default HOST
  {
    const sp = await freePort();
    await start({ SERVER_PORT: String(sp), SERVER_IP: '203.0.113.10', P_SERVER_UUID: 'smoke-uuid', PUBLIC_IP_DISCOVERY: 'false' });
    assert(output.includes(`http://203.0.113.10:${sp}/`) && output.includes(`http://203.0.113.10:${sp}/v1`), 'panel + API URL from SERVER_IP:SERVER_PORT');
    assert(output.includes('from SERVER_PORT') && output.includes('Pterodactyl'), 'console names SERVER_PORT + platform');
    assert(!output.includes('0.0.0.0'), 'never prints 0.0.0.0');
    const h = await fetch(`http://127.0.0.1:${sp}/healthz`);
    assert(h.status === 200, 'listening on SERVER_PORT');
    await stop();
    ok(`Pterodactyl-style env: listens on SERVER_PORT ${sp}, prints http://203.0.113.10:${sp}/`);
  }

  // PORT as unix socket (Passenger / iisnode style)
  if (process.platform !== 'win32') {
    const sock = path.join(os.tmpdir(), `arshia-${process.pid}.sock`);
    await start({ PORT: sock, BASE_PATH: BASE });
    const body = await new Promise((resolve, reject) => {
      http.get({ socketPath: sock, path: `${BASE}/healthz` }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => resolve(d)); }).on('error', reject);
    });
    assert(JSON.parse(body).ok === true, 'healthz over unix socket');
    await stop();
    ok('non-numeric PORT (unix socket path) works');
  }
  console.log('\nSMOKE TEST PASSED');
} catch (e) {
  console.error(`\nSMOKE TEST FAILED: ${e.message}\n--- app output ---\n${output}`);
  process.exitCode = 1;
  if (child && child.exitCode === null) child.kill('SIGKILL');
} finally {
  mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(otherCwd, { recursive: true, force: true });
}
