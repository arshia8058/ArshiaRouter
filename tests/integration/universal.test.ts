import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addModel, addProvider, chat, createKey, createTestApp, type TestApp } from '../helpers/testApp.js';
import { parseModelList } from '../../server/src/adapters/openai.js';
import { rejectedParams } from '../../server/src/adapters/common.js';

/**
 * A picky OpenAI-compatible relay, modelled on real ones (vLLM `extra=forbid`, Azure-style
 * "Unrecognized request argument", relays that answer an unknown model with 400).
 * style: 'openai' → 400 "Unrecognized request argument supplied: x"; 'pydantic' → 422 detail[].loc.
 */
interface Strict {
  url: string;
  requests: Array<{ path: string; body: any }>;
  allowed: Set<string>;
  models: string[];
  style: 'openai' | 'pydantic';
  modelsBody: any;
  close(): Promise<void>;
}

async function startStrict(): Promise<Strict> {
  const st = {
    requests: [] as Array<{ path: string; body: any }>,
    allowed: new Set(['model', 'messages', 'stream', 'temperature', 'max_tokens', 'tools', 'tool_choice', 'stream_options', 'stop', 'top_p']),
    models: ['strict-model', 'other/model:free'],
    style: 'openai' as 'openai' | 'pydantic',
    modelsBody: null as any
  };
  const server = http.createServer((req, res) => {
    const c: Buffer[] = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      let body: any = null;
      try {
        body = c.length ? JSON.parse(Buffer.concat(c).toString()) : null;
      } catch {
        /* ignore */
      }
      st.requests.push({ path: url.pathname, body });
      const json = (s: number, o: unknown) => {
        res.writeHead(s, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (req.method === 'GET' && url.pathname.endsWith('/models')) return json(200, st.modelsBody ?? { object: 'list', data: st.models.map((id) => ({ id, object: 'model' })) });
      if (req.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
        const bad = Object.keys(body ?? {}).filter((k) => !st.allowed.has(k));
        if (bad.length) {
          if (st.style === 'pydantic') return json(422, { detail: bad.map((k) => ({ type: 'extra_forbidden', loc: ['body', k], msg: 'Extra inputs are not permitted', input: body[k] })) });
          return json(400, { error: { message: `Unrecognized request argument supplied: ${bad.join(', ')}`, type: 'invalid_request_error', param: null, code: null } });
        }
        if (!st.models.includes(body.model)) return json(400, { error: { message: `Invalid model: ${body.model} is not available on this relay`, type: 'invalid_request_error' } });
        return json(200, {
          id: 'c1', object: 'chat.completion', created: 1, model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: `ok from ${body.model}` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 }
        });
      }
      json(404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  return Object.assign(st, { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }) });
}

describe('1.5 universal provider compatibility (Hermes Agent real-world failures)', () => {
  let t: TestApp;
  let s: Strict;
  let s2: Strict;
  let key: string;
  let strictId: number;

  beforeAll(async () => {
    s = await startStrict();
    s2 = await startStrict();
    s2.models = ['second-only'];
    t = await createTestApp();
    strictId = await addProvider(t, 'LLMs Relay', `${s.url}/v1`, ['sk-relay-1111111111'], { priority: 10 });
    await addModel(t, strictId, 'strict-model', { caps: { streaming: true, tools: true }, contextLength: 32768 });
    const p2 = await addProvider(t, 'second', `${s2.url}/v1`, ['sk-second-1111111111'], { priority: 20 });
    await addModel(t, p2, 'second-registered');
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t.close();
    await s.close();
    await s2.close();
  });

  it('forwards a manually typed bare model id unchanged instead of 404 (unknownModelRouting=all), failing over on 400 "invalid model"', async () => {
    s.requests.length = 0;
    s2.requests.length = 0;
    const r = await chat(t, key, { model: 'second-only' }); // registered nowhere; LLMs Relay answers 400 invalid model
    expect(r.status).toBe(200);
    expect(r.json.choices[0].message.content).toBe('ok from second-only');
    expect(s.requests.find((x) => x.path.endsWith('/chat/completions'))?.body.model).toBe('second-only');
    expect(s2.requests.find((x) => x.path.endsWith('/chat/completions'))?.body.model).toBe('second-only');
  });

  it('manual id with slashes/colons is passed through unchanged; "provider" and "reject" policies work', async () => {
    const r = await chat(t, key, { model: 'other/model:free' });
    expect(r.status).toBe(200);
    expect(r.json.choices[0].message.content).toBe('ok from other/model:free');
    t.ctx.settings.updateRouter({ unknownModelRouting: 'provider', unknownModelProvider: 'second' });
    s.requests.length = 0;
    const p = await chat(t, key, { model: 'second-only' });
    expect(p.status).toBe(200);
    expect(s.requests.length).toBe(0);
    t.ctx.settings.updateRouter({ unknownModelRouting: 'reject' });
    const n = await chat(t, key, { model: 'second-only' });
    expect(n.status).toBe(404);
    expect(n.json.error.code).toBe('model_not_found');
    t.ctx.settings.updateRouter({ unknownModelRouting: 'all', unknownModelProvider: '' });
  });

  it('retries without a parameter the upstream rejects (Hermes sends reasoning_effort by default) and remembers it', async () => {
    s.requests.length = 0;
    const body = { model: 'LLMs Relay/strict-model', reasoning_effort: 'medium', parallel_tool_calls: true };
    const r = await chat(t, key, body);
    expect(r.status).toBe(200);
    const posts = s.requests.filter((x) => x.path.endsWith('/chat/completions'));
    expect(posts.length).toBeGreaterThanOrEqual(2);
    expect(posts.at(-1)!.body.reasoning_effort).toBeUndefined();
    expect(posts.at(-1)!.body.parallel_tool_calls).toBeUndefined();
    s.requests.length = 0;
    const again = await chat(t, key, body);
    expect(again.status).toBe(200);
    expect(s.requests.filter((x) => x.path.endsWith('/chat/completions')).length).toBe(1); // learned: dropped up front
  });

  it('understands pydantic 422 extra_forbidden and never strips protected fields', async () => {
    s.style = 'pydantic';
    s.requests.length = 0;
    const r = await chat(t, key, { model: 'strict-model', metadata: { a: 1 }, seed: 7 });
    s.style = 'openai';
    expect(r.status).toBe(200);
    const last = s.requests.filter((x) => x.path.endsWith('/chat/completions')).at(-1)!.body;
    expect(last.metadata).toBeUndefined();
    expect(last.seed).toBeUndefined();
    expect(last.messages).toBeDefined();
    expect(rejectedParams('Unrecognized request argument supplied: messages, tools', { messages: [], tools: [], seed: 1 })).toEqual([]);
    expect(rejectedParams("Unknown parameter: 'store'.", { store: true, user: 'u' })).toEqual(['store']);
    expect(rejectedParams('rate limit exceeded for user', { user: 'u' })).toEqual([]);
  });

  it('drops OpenRouter-only fields for non-OpenRouter upstreams; dropParams / paramOverrides apply', async () => {
    s.allowed.add('provider');
    s.allowed.add('transforms');
    s.allowed.add('n');
    s.requests.length = 0;
    await chat(t, key, { model: 'strict-model', provider: { order: ['x'] }, transforms: ['middle-out'], models: ['a', 'b'] });
    let last = s.requests.filter((x) => x.path.endsWith('/chat/completions')).at(-1)!.body;
    expect(last.provider).toBeUndefined();
    expect(last.transforms).toBeUndefined();
    expect(last.models).toBeUndefined();
    const put = await t.admin('PUT', `/api/admin/providers/${strictId}`, { options: { dropParams: ['temperature'], paramOverrides: { max_tokens: 99, top_p: null } } });
    expect(put.status).toBe(200);
    s.requests.length = 0;
    const r = await chat(t, key, { model: 'strict-model', temperature: 0.2, max_tokens: 5, top_p: 0.5 });
    expect(r.status).toBe(200);
    last = s.requests.filter((x) => x.path.endsWith('/chat/completions')).at(-1)!.body;
    expect(last.temperature).toBeUndefined();
    expect(last.top_p).toBeUndefined();
    expect(last.max_tokens).toBe(99);
    await t.admin('PUT', `/api/admin/providers/${strictId}`, { options: {} });
  });

  it('/v1/models: ASCII slug id for names with spaces, OpenRouter-style context_length + capabilities; slug is routable', async () => {
    const r = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    const j = await r.json();
    const ids = j.data.map((m: any) => m.id);
    expect(ids).toContain('llms-relay/strict-model');
    expect(ids).toContain('LLMs Relay/strict-model');
    const m = j.data.find((x: any) => x.id === 'llms-relay/strict-model');
    expect(m.context_length).toBe(32768);
    expect(m.top_provider.context_length).toBe(32768);
    expect(m.capabilities.tools).toBe(true);
    expect(m.supported_parameters).toContain('tools');
    for (const x of j.data) expect(typeof x.owned_by).toBe('string');
    const c = await chat(t, key, { model: 'llms-relay/strict-model' });
    expect(c.status).toBe(200);
  });

  it('non-browser probes for other server kinds (/props, /version) get JSON 404, not the panel HTML', async () => {
    for (const p of ['/props', '/version']) {
      const r = await fetch(`${t.baseUrl}${p}`, { headers: { authorization: `Bearer ${key}`, accept: '*/*', 'user-agent': 'python-httpx/0.28.1' } });
      expect(r.status).toBe(404);
      expect(r.headers.get('content-type')).toContain('application/json');
    }
    const page = await fetch(`${t.baseUrl}/providers`, { headers: { accept: 'text/html,application/xhtml+xml' } });
    expect(page.headers.get('content-type') ?? '').not.toContain('application/json');
  });

  it('sync stores context_length / caps from OpenRouter-style and odd /models shapes', async () => {
    expect(parseModelList({ data: [{ id: 'a/b', top_provider: { context_length: 1000 }, supported_parameters: ['tools', 'reasoning'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }] })[0]).toMatchObject({
      id: 'a/b', contextLength: 1000, category: 'chat', caps: { tools: true, reasoning: true, vision: true }
    });
    expect(parseModelList({ models: [{ name: 'x', context_window: '8192' }] })[0]).toMatchObject({ id: 'x', contextLength: 8192 });
    expect(parseModelList(['m1', 'm2']).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(parseModelList({ result: { data: [{ id: 'nested' }] } })[0].id).toBe('nested');
    expect(parseModelList({ 'gpt-x': { owned_by: 'me', context_length: 4096 } })[0]).toMatchObject({ id: 'gpt-x', contextLength: 4096 });
    expect(parseModelList([{ name: 'openai-fast', tools: true, vision: false, reasoning: true }])[0].caps).toMatchObject({ tools: true, vision: false, reasoning: true });
    expect(parseModelList({ data: [{ id: 'img', architecture: { output_modalities: ['image'] } }] })[0].category).toBe('image');
    s.modelsBody = { object: 'list', data: [{ id: 'strict-model', context_length: 32768 }, { id: 'fresh', context_length: 128000, supported_parameters: ['tools'] }] };
    const sync = await t.admin('POST', `/api/admin/providers/${strictId}/sync-models`, {});
    expect(sync.status).toBe(200);
    s.modelsBody = null;
    const r = await fetch(`${t.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    const fresh = (await r.json()).data.find((x: any) => x.id === 'llms-relay/fresh');
    expect(fresh.context_length).toBe(128000);
    expect(fresh.capabilities.tools).toBe(true);
  });

  it('a model test that shows tools are unsupported records caps.tools=false on the model, provider stays healthy', async () => {
    const m = await addModel(t, strictId, 'no-tools-model', { caps: { streaming: true, tools: true } });
    s.models.push('no-tools-model');
    const r = await t.admin('POST', `/api/admin/models/${m.id}/test`, { mode: 'tools' });
    expect(r.status).toBe(200);
    expect(r.json.valid).toBe(false);
    const list = await t.admin('GET', '/api/admin/models');
    const row = (list.json.models ?? list.json).find((x: any) => x.id === m.id);
    expect(row.caps.tools).toBe(false);
    const c = await chat(t, key, { model: 'llms-relay/strict-model' });
    expect(c.status).toBe(200);
  });
});
