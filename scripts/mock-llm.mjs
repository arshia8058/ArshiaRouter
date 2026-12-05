#!/usr/bin/env node
/**
 * Deterministic multi-protocol LLM mock used by the tool-calling tests and the Hermes e2e run.
 *
 * Protocols (each written from the provider's public API reference, not from any SDK code):
 *   OpenAI     GET  /v1/models                      POST /v1/chat/completions   (stream + tools)
 *   Anthropic  GET  /anthropic/v1/models            POST /anthropic/v1/messages (stream + tools)
 *   Gemini     GET  /gemini/v1beta/models           POST /gemini/v1beta/models/{m}:generateContent
 *                                                   POST /gemini/v1beta/models/{m}:streamGenerateContent?alt=sse
 *                                                   POST /gemini/v1beta/models/{m}:batchEmbedContents
 *
 * Agent behaviour (same for all three):
 *   - when tools are offered and no tool result came after the last user turn, the model calls
 *     a tool: `MOCK_TOOL <name> <json-args>` in the user text picks it explicitly, otherwise a
 *     harmless default (terminal → `echo`, else the first tool with `{}`-ish args)
 *   - after a tool result it answers: "TOOL_RESULT_SEEN: <first 120 chars of the result>"
 *   - otherwise it answers: "MOCK[<model>] turn=<number of user turns> echo=<last user text>"
 * Keys: any non-empty key is accepted except "bad-key" (401/403 like the real APIs).
 * Model "missing-model" → 404 in the provider's own error format.
 *
 * CLI: node scripts/mock-llm.mjs [port]   (prints the base URL)
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const MODELS = ['mock-tools', 'vendor/model:free', 'mock-slow'];
const GEMINI_MODELS = ['gemini-mock-flash', 'gemini-mock-pro'];
const ANTHROPIC_MODELS = ['claude-mock-1'];

function readBody(req) {
  return new Promise((resolve) => {
    const c = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => resolve(Buffer.concat(c).toString('utf8')));
  });
}

const textOfOpenAI = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (p?.type === 'text' ? p.text : '')).join('') : '';

/** Shared decision logic. msgs: [{role:'user'|'assistant'|'tool', text, toolCalls?:[{name}]}]; tools: [{name, params}] */
function decide(model, msgs, tools) {
  let lastUser = -1;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
  const userTurns = msgs.filter((m) => m.role === 'user').length;
  const toolAfter = msgs.slice(lastUser + 1).find((m) => m.role === 'tool');
  const lastToolMsg = [...msgs].reverse().find((m) => m.role === 'tool');
  const userText = lastUser >= 0 ? msgs[lastUser].text : '';
  if (toolAfter || (lastToolMsg && msgs[msgs.length - 1].role === 'tool')) {
    return { text: `TOOL_RESULT_SEEN: ${String(lastToolMsg.text).replace(/\s+/g, ' ').slice(0, 120)}` };
  }
  if (tools.length && !/NO_TOOLS/.test(userText)) {
    const m = /MOCK_TOOL\s+(\S+)\s+(\{.*\})/s.exec(userText);
    if (m && tools.some((t) => t.name === m[1])) {
      let args = {};
      try { args = JSON.parse(m[2]); } catch { args = {}; }
      return { call: { name: m[1], args } };
    }
    const term = tools.find((t) => t.name === 'terminal');
    if (term) return { call: { name: 'terminal', args: { command: 'echo hermes-tool-ok-$((6*7))' } } };
    const first = tools[0];
    const args = {};
    const props = first.params?.properties ?? {};
    for (const r of first.params?.required ?? []) {
      const t = props[r]?.type;
      args[r] = t === 'number' || t === 'integer' ? 1 : t === 'boolean' ? true : t === 'array' ? [] : t === 'object' ? {} : 'mock';
    }
    return { call: { name: first.name, args } };
  }
  return { text: `MOCK[${model}] turn=${userTurns} echo=${userText.slice(0, 200)}` };
}

function words(s) {
  const out = [];
  for (let i = 0; i < s.length; i += 7) out.push(s.slice(i, i + 7));
  return out.length ? out : [''];
}

export async function startMockLlm({ port = 0, host = '127.0.0.1' } = {}) {
  const log = [];
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const raw = await readBody(req);
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    log.push({ method: req.method, path: url.pathname + url.search, headers: req.headers, body });
    const json = (status, obj, h = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(obj)); };
    const p = url.pathname;
    let aborted = false;
    req.on('close', () => { if (!res.writableFinished) aborted = true; });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // ---------------- Gemini ----------------
    if (p.startsWith('/gemini/')) {
      const key = req.headers['x-goog-api-key'] || url.searchParams.get('key') || '';
      if (!key || key === 'bad-key') return json(key ? 400 : 403, { error: { code: key ? 400 : 403, message: key ? 'API key not valid. Please pass a valid API key.' : 'Method doesn\'t allow unregistered callers', status: key ? 'INVALID_ARGUMENT' : 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } });
      if (req.method === 'GET' && p === '/gemini/v1beta/models') {
        return json(200, { models: [...GEMINI_MODELS, 'text-embedding-mock'].map((m) => ({ name: `models/${m}`, version: '001', displayName: m, description: 'mock', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: m.includes('embedding') ? ['embedContent', 'batchEmbedContents'] : ['generateContent', 'countTokens'] })) });
      }
      const m = /^\/gemini\/v1beta\/(.+):(generateContent|streamGenerateContent|batchEmbedContents|embedContent)$/.exec(p);
      if (!m || req.method !== 'POST') return json(404, { error: { code: 404, message: `Not found: ${p}`, status: 'NOT_FOUND' } });
      const modelName = decodeURIComponent(m[1]).replace(/^models\//, '');
      if (![...GEMINI_MODELS, 'text-embedding-mock'].includes(modelName)) return json(404, { error: { code: 404, message: `models/${modelName} is not found for API version v1beta, or is not supported for generateContent.`, status: 'NOT_FOUND' } });
      if (m[2] === 'batchEmbedContents') {
        return json(200, { embeddings: (body?.requests ?? []).map((r, i) => ({ values: [0.1 * (i + 1), 0.2, 0.3, (r?.content?.parts?.[0]?.text ?? '').length] })) });
      }
      if (!body || !Array.isArray(body.contents) || !body.contents.length) return json(400, { error: { code: 400, message: '* GenerateContentRequest.contents: contents is not specified', status: 'INVALID_ARGUMENT' } });
      // faithful-ish schema validation: the real API rejects unknown Schema fields in `parameters`
      const ALLOWED = new Set(['type', 'format', 'title', 'description', 'nullable', 'enum', 'maxItems', 'minItems', 'properties', 'required', 'minProperties', 'maxProperties', 'minLength', 'maxLength', 'pattern', 'example', 'anyOf', 'propertyOrdering', 'default', 'items', 'minimum', 'maximum']);
      const badKey = (s, path) => {
        if (!s || typeof s !== 'object') return null;
        for (const [k, v] of Object.entries(s)) {
          if (!ALLOWED.has(k)) return `${path}.${k}`;
          if (k === 'properties') for (const [pk, pv] of Object.entries(v ?? {})) { const b = badKey(pv, `${path}.properties[${pk}]`); if (b) return b; }
          if (k === 'items') { const b = badKey(v, `${path}.items`); if (b) return b; }
          if (k === 'anyOf') for (const [i, x] of (v ?? []).entries()) { const b = badKey(x, `${path}.anyOf[${i}]`); if (b) return b; }
          if (k === 'type' && Array.isArray(v)) return `${path}.type (array)`;
        }
        return null;
      };
      const decls = (body.tools ?? []).flatMap((t) => t.functionDeclarations ?? []);
      for (const d of decls) {
        const b = badKey(d.parameters, `function_declarations[${d.name}].parameters`);
        if (b) return json(400, { error: { code: 400, message: `Invalid JSON payload received. Unknown name "${b.split('.').pop()}" at '${b}': Cannot find field.`, status: 'INVALID_ARGUMENT' } });
      }
      const msgs = [];
      for (const c of body.contents) {
        for (const part of c.parts ?? []) {
          if (part.text != null) msgs.push({ role: c.role === 'model' ? 'assistant' : 'user', text: part.text });
          else if (part.functionResponse) msgs.push({ role: 'tool', text: JSON.stringify(part.functionResponse.response) });
          else if (part.functionCall) msgs.push({ role: 'assistant', text: '' });
        }
      }
      // Gemini rejects a functionResponse turn that does not follow a functionCall turn
      for (let i = 0; i < body.contents.length; i++) {
        const c = body.contents[i];
        if ((c.parts ?? []).some((x) => x.functionResponse)) {
          const prev = body.contents[i - 1];
          if (!prev || prev.role !== 'model' || !(prev.parts ?? []).some((x) => x.functionCall)) {
            return json(400, { error: { code: 400, message: 'Please ensure that function response turn comes immediately after a function call turn.', status: 'INVALID_ARGUMENT' } });
          }
        }
      }
      const tools = decls.map((d) => ({ name: d.name, params: d.parameters }));
      const mode = body.toolConfig?.functionCallingConfig?.mode;
      const d = decide(modelName, msgs, mode === 'NONE' ? [] : tools);
      const usageMetadata = { promptTokenCount: 11, candidatesTokenCount: 5, totalTokenCount: 16 };
      const sig = 'c2lnLW1vY2s=';
      const parts = d.call ? [{ functionCall: { name: d.call.name, args: d.call.args }, thoughtSignature: sig }] : [{ text: d.text }];
      if (m[2] === 'generateContent') {
        return json(200, { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata, modelVersion: modelName, responseId: crypto.randomUUID() });
      }
      if (url.searchParams.get('alt') !== 'sse') return json(400, { error: { code: 400, message: 'mock only supports alt=sse', status: 'INVALID_ARGUMENT' } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (d.call) {
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata, modelVersion: modelName })}\r\n\r\n`);
      } else {
        const ws = words(d.text);
        ws.forEach((w, i) => res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: w }] }, ...(i === ws.length - 1 ? { finishReason: 'STOP' } : {}), index: 0 }], ...(i === ws.length - 1 ? { usageMetadata } : {}), modelVersion: modelName })}\r\n\r\n`));
      }
      return res.end();
    }

    // ---------------- Anthropic ----------------
    if (p.startsWith('/anthropic/')) {
      const key = req.headers['x-api-key'] || '';
      if (!key || key === 'bad-key') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (req.method === 'GET' && p === '/anthropic/v1/models') return json(200, { data: ANTHROPIC_MODELS.map((id) => ({ type: 'model', id, display_name: id, created_at: '2025-01-01T00:00:00Z' })), has_more: false });
      if (req.method !== 'POST' || p !== '/anthropic/v1/messages') return json(404, { type: 'error', error: { type: 'not_found_error', message: 'Not found' } });
      if (!ANTHROPIC_MODELS.includes(body?.model)) return json(404, { type: 'error', error: { type: 'not_found_error', message: `model: ${body?.model}` } });
      if (!body.max_tokens) return json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: Field required' } });
      const msgs = [];
      const pending = new Set();
      for (const mm of body.messages ?? []) {
        const blocks = typeof mm.content === 'string' ? [{ type: 'text', text: mm.content }] : mm.content;
        for (const b of blocks) {
          if (b.type === 'text') msgs.push({ role: mm.role, text: b.text });
          else if (b.type === 'tool_use') { pending.add(b.id); msgs.push({ role: 'assistant', text: '' }); }
          else if (b.type === 'tool_result') {
            if (!pending.has(b.tool_use_id)) return json(400, { type: 'error', error: { type: 'invalid_request_error', message: `unexpected tool_use_id found in tool_result blocks: ${b.tool_use_id}` } });
            msgs.push({ role: 'tool', text: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) });
          }
        }
      }
      const tools = (body.tools ?? []).map((t) => ({ name: t.name, params: t.input_schema }));
      const d = decide(body.model, msgs, body.tool_choice?.type === 'none' ? [] : tools);
      const id = `msg_${crypto.randomUUID().slice(0, 12)}`;
      const toolId = `toolu_${crypto.randomUUID().slice(0, 12)}`;
      const content = d.call ? [{ type: 'tool_use', id: toolId, name: d.call.name, input: d.call.args }] : [{ type: 'text', text: d.text }];
      const stop = d.call ? 'tool_use' : 'end_turn';
      if (!body.stream) return json(200, { id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 6 } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } });
      if (d.call) {
        ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: toolId, name: d.call.name, input: {} } });
        const a = JSON.stringify(d.call.args);
        const half = Math.floor(a.length / 2);
        ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: a.slice(0, half) } });
        ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: a.slice(half) } });
      } else {
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        for (const w of words(d.text)) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: w } });
      }
      ev('content_block_stop', { index: 0 });
      ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 6 } });
      ev('message_stop', {});
      return res.end();
    }

    // ---------------- OpenAI ----------------
    const auth = String(req.headers.authorization || '');
    const key = auth.replace(/^Bearer\s+/i, '');
    if (!key || key === 'bad-key') return json(401, { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } });
    if (req.method === 'GET' && p === '/v1/models') return json(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', created: 1700000000, owned_by: 'mock' })) });
    if (req.method !== 'POST' || p !== '/v1/chat/completions') return json(404, { error: { message: `Unknown path ${p}`, type: 'invalid_request_error', code: 'not_found' } });
    if (!MODELS.includes(body?.model)) return json(404, { error: { message: `The model \`${body?.model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } });
    // validate the tool-call protocol like OpenAI does
    const ids = new Set();
    const msgs = [];
    for (const mm of body.messages ?? []) {
      if (mm.role === 'assistant') for (const t of mm.tool_calls ?? []) ids.add(t.id);
      if (mm.role === 'tool' && !ids.has(mm.tool_call_id)) return json(400, { error: { message: "Invalid parameter: messages with role 'tool' must be a response to a preceeding message with 'tool_calls'.", type: 'invalid_request_error', param: 'messages', code: null } });
      msgs.push({ role: mm.role === 'system' || mm.role === 'developer' ? 'system' : mm.role, text: textOfOpenAI(mm.content) });
    }
    const tools = (body.tools ?? []).filter((t) => t.type === 'function').map((t) => ({ name: t.function.name, params: t.function.parameters }));
    const d = decide(body.model, msgs, body.tool_choice === 'none' ? [] : tools);
    if (body.model === 'mock-slow') await sleep(Number(url.searchParams.get('delay') ?? 1500));
    const id = `chatcmpl-${crypto.randomUUID().slice(0, 12)}`;
    const created = Math.floor(Date.now() / 1000);
    const usage = { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 };
    const callId = `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    if (!body.stream) {
      const message = d.call
        ? { role: 'assistant', content: null, tool_calls: [{ id: callId, type: 'function', function: { name: d.call.name, arguments: JSON.stringify(d.call.args) } }] }
        : { role: 'assistant', content: d.text };
      return json(200, { id, object: 'chat.completion', created, model: body.model, choices: [{ index: 0, message, finish_reason: d.call ? 'tool_calls' : 'stop' }], usage });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: 'assistant', content: '' });
    if (d.call) {
      const a = JSON.stringify(d.call.args);
      const half = Math.floor(a.length / 2);
      chunk({ tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: d.call.name, arguments: '' } }] });
      chunk({ tool_calls: [{ index: 0, function: { arguments: a.slice(0, half) } }] });
      chunk({ tool_calls: [{ index: 0, function: { arguments: a.slice(half) } }] });
      chunk({}, 'tool_calls');
    } else {
      for (const w of words(d.text)) {
        if (aborted) return;
        chunk({ content: w });
        if (body.model === 'mock-slow') await sleep(200);
      }
      chunk({}, 'stop');
    }
    if (body.stream_options?.include_usage) res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices: [], usage })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(port, host, r));
  const addr = server.address();
  const base = `http://${host}:${addr.port}`;
  return {
    base,
    openai: `${base}/v1`,
    anthropic: `${base}/anthropic/v1`,
    gemini: `${base}/gemini/v1beta`,
    log,
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const m = await startMockLlm({ port: Number(process.argv[2] ?? 0) });
  console.log(m.base);
  if (process.env.MOCK_LOG) setInterval(() => { while (m.log.length) { const e = m.log.shift(); console.error(`${e.method} ${e.path} tools=${e.body?.tools?.length ?? 0} msgs=${e.body?.messages?.length ?? e.body?.contents?.length ?? 0} stream=${!!e.body?.stream}`); } }, 200);
}
