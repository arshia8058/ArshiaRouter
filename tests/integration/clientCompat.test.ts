import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore — plain ESM helper shared with the Hermes e2e script
import { startMockLlm } from '../../scripts/mock-llm.mjs';
import { createKey, createTestApp, parseSse, type TestApp } from '../helpers/testApp.js';
import { toGeminiSchema } from '../../server/src/adapters/gemini.js';

/**
 * Client compatibility (Hermes Agent, OpenAI SDKs): model discovery with and without /v1,
 * combos in the model list, and a full tool-calling loop (call → tool result → answer),
 * streaming and non-streaming, through every protocol adapter (OpenAI, Anthropic, Gemini).
 */
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Weather for a city',
      parameters: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        properties: { city: { type: 'string', description: 'City' }, unit: { type: ['string', 'null'], enum: ['c', 'f', null] }, days: { $ref: '#/$defs/days' } },
        required: ['city'],
        $defs: { days: { type: 'integer', minimum: 1 } }
      }
    }
  }
];

describe('client compatibility: Hermes-style discovery + tool-calling loops', () => {
  let t: TestApp;
  let mock: any;
  let key: string;

  beforeAll(async () => {
    mock = await startMockLlm();
    const dataDir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'arshia-compat-'));
    // a built panel is present, as in the release zip: the SPA fallback must not swallow API paths
    const web = path.join(dataDir, 'web');
    fs.mkdirSync(web, { recursive: true });
    fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><html><head></head><body>panel</body></html>');
    t = await createTestApp({ dataDir, config: { webDir: web } });
    const add = async (body: any) => {
      const r = await t.admin('POST', '/api/admin/providers', body);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      const s = await t.admin('POST', `/api/admin/providers/${r.json.id}/sync-models`, {});
      expect(s.status, JSON.stringify(s.json)).toBe(200);
      return r.json.id;
    };
    await add({ name: 'oai', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: 'sk-oai-123456' });
    await add({ name: 'claude', adapter: 'anthropic', baseUrl: mock.anthropic, apiKey: 'sk-ant-123456' });
    await add({ name: 'gem', adapter: 'gemini', baseUrl: mock.gemini, apiKey: 'AIza-mock-123456' });
    const c = await t.admin('POST', '/api/admin/combos', { name: 'agent-combo:v1', models: ['oai/nope-model', 'gem/gemini-mock-flash', 'claude/claude-mock-1'] });
    expect(c.status, JSON.stringify(c.json)).toBe(200);
    key = (await createKey(t)).secret;
  });
  afterAll(async () => {
    await t?.close();
    await mock?.close();
  });

  const H = () => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });

  it('serves the model list at /v1/models AND /models (no SPA html), with combos and slash/colon ids unchanged', async () => {
    for (const p of ['/v1/models', '/models']) {
      const r = await fetch(`${t.baseUrl}${p}`, { headers: H() });
      expect(r.status, p).toBe(200);
      expect(r.headers.get('content-type')).toContain('application/json');
      const j = await r.json();
      const ids = j.data.map((m: any) => m.id);
      for (const id of ['agent-combo:v1', 'oai/vendor/model:free', 'vendor/model:free', 'gem/gemini-mock-flash', 'claude/claude-mock-1']) expect(ids, `${p} ${id}`).toContain(id);
      for (const m of j.data) {
        expect(m.object).toBe('model');
        expect(typeof m.created).toBe('number');
        expect(typeof m.owned_by).toBe('string');
      }
    }
    const one = await fetch(`${t.baseUrl}/models/${encodeURIComponent('agent-combo:v1')}`, { headers: H() });
    expect(one.status).toBe(200);
    expect((await one.json()).id).toBe('agent-combo:v1');
  });

  it('serves chat at /chat/completions without the /v1 prefix and returns OpenAI-shaped JSON errors there', async () => {
    const r = await fetch(`${t.baseUrl}/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model: 'oai/mock-tools', messages: [{ role: 'user', content: 'hi NO_TOOLS' }] }) });
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toContain('turn=1');
    const nf = await fetch(`${t.baseUrl}/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model: 'no-such-model-anywhere', messages: [{ role: 'user', content: 'x' }] }) });
    expect(nf.status).toBe(404);
    const j = await nf.json();
    expect(j.error.type).toBeTruthy();
    expect(j.error.message).toBeTruthy();
    const unauth = await fetch(`${t.baseUrl}/models`);
    expect(unauth.status).toBe(401);
    expect((await unauth.json()).error.code).toBe('missing_api_key');
  });

  async function loop(model: string, stream: boolean) {
    const messages: any[] = [
      { role: 'system', content: 'You are a test agent.' },
      { role: 'user', content: 'What is the weather in Tehran?' }
    ];
    const call = async () => {
      const r = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model, messages, tools: TOOLS, stream, ...(stream ? { stream_options: { include_usage: true } } : {}) }) });
      const text = await r.text();
      expect(r.status, text).toBe(200);
      if (!stream) return JSON.parse(text);
      // reassemble a streamed response the way the OpenAI SDK does
      const events = parseSse(text);
      expect(events[events.length - 1]).toBe('[DONE]');
      const msg: any = { role: 'assistant', content: '' };
      let finish: string | null = null;
      let usage: any = null;
      const calls: any[] = [];
      for (const e of events) {
        if (e === '[DONE]') continue;
        if (e.usage) usage = e.usage;
        for (const ch of e.choices ?? []) {
          const d = ch.delta ?? {};
          if (d.content) msg.content += d.content;
          for (const tc of d.tool_calls ?? []) {
            const slot = (calls[tc.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
            if (tc.id) slot.id = tc.id;
            if (tc.function?.name) slot.function.name += tc.function.name;
            if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
          }
          if (ch.finish_reason) finish = ch.finish_reason;
        }
      }
      if (calls.length) msg.tool_calls = calls;
      return { choices: [{ message: msg, finish_reason: finish }], usage };
    };
    const first = await call();
    expect(first.choices[0].finish_reason).toBe('tool_calls');
    const tc = first.choices[0].message.tool_calls[0];
    expect(tc.function.name).toBe('get_weather');
    expect(JSON.parse(tc.function.arguments)).toEqual({ city: 'mock' });
    expect(tc.id).toBeTruthy();
    messages.push({ role: 'assistant', content: first.choices[0].message.content || null, tool_calls: first.choices[0].message.tool_calls });
    messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ temp_c: 31, sky: 'clear' }) });
    const second = await call();
    expect(second.choices[0].finish_reason).toBe('stop');
    expect(second.choices[0].message.content).toContain('TOOL_RESULT_SEEN');
    expect(second.choices[0].message.content).toContain('temp_c');
    expect(second.usage?.prompt_tokens).toBeGreaterThan(0);
    // multi-turn: a follow-up user message in the same conversation
    messages.push({ role: 'assistant', content: second.choices[0].message.content });
    messages.push({ role: 'user', content: 'thanks NO_TOOLS' });
    const third = await call();
    expect(third.choices[0].message.content).toMatch(/turn=2/);
    return messages;
  }

  for (const [label, model] of [
    ['OpenAI-compatible', 'oai/mock-tools'],
    ['Anthropic', 'claude/claude-mock-1'],
    ['Gemini native', 'gem/gemini-mock-flash'],
    ['combo (404 → Gemini fallback)', 'agent-combo:v1']
  ] as const) {
    it(`tool-calling loop, non-streaming — ${label}`, async () => {
      await loop(model, false);
    });
    it(`tool-calling loop, streaming with tool_call deltas + usage — ${label}`, async () => {
      await loop(model, true);
    });
  }

  it('Gemini: request is translated per the REST reference (systemInstruction, functionDeclarations, functionResponse, thoughtSignature round-trip, x-goog-api-key)', async () => {
    mock.log.length = 0;
    await loop('gem/gemini-mock-flash', false);
    const calls = mock.log.filter((e: any) => e.path.includes(':generateContent'));
    expect(calls.length).toBe(3);
    const second = calls[1];
    expect(second.headers['x-goog-api-key']).toBe('AIza-mock-123456');
    expect(second.path).toBe('/gemini/v1beta/models/gemini-mock-flash:generateContent');
    expect(second.body.systemInstruction.parts[0].text).toBe('You are a test agent.');
    const decl = second.body.tools[0].functionDeclarations[0];
    expect(decl.name).toBe('get_weather');
    expect(decl.parameters.additionalProperties).toBeUndefined();
    expect(decl.parameters.properties.unit).toMatchObject({ type: 'string', nullable: true });
    expect(decl.parameters.properties.days).toMatchObject({ type: 'integer', minimum: 1 });
    const model = second.body.contents.find((c: any) => c.role === 'model');
    expect(model.parts[0].functionCall).toEqual({ name: 'get_weather', args: { city: 'mock' } });
    expect(model.parts[0].thoughtSignature).toBe('c2lnLW1vY2s=');
    const fr = second.body.contents[second.body.contents.length - 1].parts[0].functionResponse;
    expect(fr).toEqual({ name: 'get_weather', response: { temp_c: 31, sky: 'clear' } });
    const streamed = mock.log.length;
    await loop('gem/gemini-mock-flash', true);
    expect(mock.log.slice(streamed).some((e: any) => e.path.includes(':streamGenerateContent?alt=sse'))).toBe(true);
  });

  it('toGeminiSchema drops unsupported JSON-Schema keywords and resolves $ref', () => {
    const s = toGeminiSchema(TOOLS[0].function.parameters);
    expect(Object.keys(s).sort()).toEqual(['properties', 'required', 'type']);
    expect(s.properties.days).toEqual({ type: 'integer', minimum: 1 });
  });

  it('Gemini embeddings via batchEmbedContents', async () => {
    const r = await fetch(`${t.baseUrl}/v1/embeddings`, { method: 'POST', headers: H(), body: JSON.stringify({ model: 'gem/text-embedding-mock', input: ['a', 'bb'] }) });
    const j = await r.json();
    expect(r.status, JSON.stringify(j)).toBe(200);
    expect(j.data).toHaveLength(2);
    expect(j.data[1].embedding[3]).toBe(2);
  });

  it('upstream errors are classified: bad key → auth (Gemini 400 API_KEY_INVALID too), missing model → 404 model_not_found', async () => {
    const p = await t.admin('POST', '/api/admin/providers', { name: 'gem-bad', adapter: 'gemini', baseUrl: mock.gemini, apiKey: 'bad-key' });
    const r = await t.admin('POST', `/api/admin/providers/${p.json.id}/test`, {});
    expect(r.json.results[0].ok).toBe(false);
    expect(r.json.results[0].error).toMatch(/API key not valid/);
    const c = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model: 'gem-bad/gemini-mock-flash', messages: [{ role: 'user', content: 'x' }] }) });
    const j = await c.json();
    expect(c.status).toBeGreaterThanOrEqual(400);
    expect(j.error.message).toMatch(/API key not valid/);
    await t.admin('DELETE', `/api/admin/providers/${p.json.id}`);
    const nf = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model: 'oai/does-not-exist', messages: [{ role: 'user', content: 'x' }] }) });
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.message).toMatch(/does not exist/);
  });

  it('a client abort mid-stream is propagated upstream', async () => {
    const ctrl = new AbortController();
    const r = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: H(), signal: ctrl.signal, body: JSON.stringify({ model: 'oai/mock-slow', stream: true, messages: [{ role: 'user', content: 'a long answer please NO_TOOLS '.repeat(4) }] }) });
    const reader = r.body!.getReader();
    await reader.read();
    ctrl.abort();
    await new Promise((res) => setTimeout(res, 2500));
    const inflight = (t.ctx.engine as any).inflight ?? 0;
    expect(inflight).toBe(0);
  });

  it('handles 20 concurrent streaming requests across adapters', async () => {
    const models = ['oai/mock-tools', 'claude/claude-mock-1', 'gem/gemini-mock-flash', 'agent-combo:v1'];
    const results = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const r = await fetch(`${t.baseUrl}/v1/chat/completions`, { method: 'POST', headers: H(), body: JSON.stringify({ model: models[i % 4], stream: true, messages: [{ role: 'user', content: `req ${i} NO_TOOLS` }] }) });
        const text = await r.text();
        return { status: r.status, text, i };
      })
    );
    for (const r of results) {
      expect(r.status).toBe(200);
      const content = parseSse(r.text).filter((e) => e !== '[DONE]').map((e: any) => e.choices?.[0]?.delta?.content ?? '').join('');
      expect(content).toContain(`req ${r.i}`);
    }
  });
});
