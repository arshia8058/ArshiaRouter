// Real end-to-end check: adds Pollinations (keyless, ~1 req/45s) as a custom OpenAI-compatible provider through the admin API
// of a freshly started build (npm run build first), fetches models, then calls /v1/chat/completions (non-stream + stream).
// Usage: node tests/real/pollinations_check.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const data = fs.mkdtempSync('/tmp/ar-poll-');
const port = 18999;
const srv = spawn('node', [`${ROOT}/dist/server/index.js`], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'Poll-Check-Pass-1!', WEB_DIR: `${ROOT}/dist/web` }, stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100; i++) { try { await fetch(base + '/healthz'); break; } catch { await sleep(100); } }
const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-arshia-csrf': '1' }, body: JSON.stringify({ username: 'admin', password: 'Poll-Check-Pass-1!' }) });
const cookie = login.headers.get('set-cookie').split(';')[0];
const api = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { cookie, 'x-arshia-csrf': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const out = {};
try {
  const p = await api('POST', '/api/admin/providers', { name: 'Pollinations رایگان', adapter: 'openai-compatible', baseUrl: 'https://text.pollinations.ai/openai', options: { authStyle: 'none', defaultModel: 'openai', paths: { models: '/../models' } } });
  out.createWithTraversal = p.status;
  const p2 = await api('POST', '/api/admin/providers', { name: 'Pollinations رایگان', adapter: 'openai-compatible', baseUrl: 'https://text.pollinations.ai/openai', options: { authStyle: 'none', defaultModel: 'openai' } });
  out.create = [p2.status, p2.json?.id];
  const id = p2.json.id;
  const t = await api('POST', `/api/admin/providers/${id}/test`, {});
  out.test = t.json;
  const s = await api('POST', `/api/admin/providers/${id}/sync-models`, {});
  out.sync = s.status === 200 ? { added: s.json.added, total: s.json.total } : s.json;
  const ms = (await api('GET', '/api/admin/models')).json.filter((m) => m.providerId === id).map((m) => m.upstreamId);
  out.models = ms.slice(0, 15);
  if (!ms.includes('openai')) out.addManual = (await api('POST', '/api/admin/models', { providerId: id, upstreamId: 'openai' })).status;
  const key = (await api('POST', '/api/admin/api-keys', { name: 'poll' })).json.secret;
  const call = async (body) => { const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, text: (await r.text()).slice(0, 600) }; };
  out.chat = await call({ model: 'Pollinations رایگان/openai', messages: [{ role: 'user', content: 'Reply with just the word: pong' }] });
  await sleep(46000);
  out.stream = await call({ model: 'Pollinations رایگان', stream: true, messages: [{ role: 'user', content: 'Reply with just the word: pong' }] });
  await sleep(1500);
  const reqs = await api('GET', `/api/admin/requests?providerId=${id}`);
  out.logs = (reqs.json.items ?? reqs.json.rows ?? []).map((r) => [r.statusCode ?? r.status_code, r.success, r.stream, r.resolvedModel ?? r.resolved_model, r.error]);
} catch (e) { out.err = String(e); }
console.log(JSON.stringify(out, null, 1));
srv.kill();
