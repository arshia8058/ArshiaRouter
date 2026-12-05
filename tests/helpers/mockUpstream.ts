import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type MockMode = 'ok' | 'fail500' | 'fail429' | 'quota' | 'fail401' | 'fail400' | 'hang' | 'streamBreak' | 'slowFirstByte' | 'badJson' | 'echoKey';

export interface MockUpstream {
  url: string;
  port: number;
  /** Behaviour per API key ("default" applies when no specific key matches). */
  modes: Map<string, MockMode>;
  requests: Array<{ path: string; key: string; body: any; headers: http.IncomingHttpHeaders }>;
  models: string[];
  delayMs: number;
  close(): Promise<void>;
}

function keyOf(req: http.IncomingMessage): string {
  const a = req.headers.authorization;
  if (typeof a === 'string') return a.replace(/^Bearer\s+/i, '');
  const x = req.headers['x-api-key'];
  return typeof x === 'string' ? x : '';
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

/** A small OpenAI-compatible (and Anthropic-compatible under /anthropic) mock server for tests. */
export async function startMockUpstream(name = 'mock'): Promise<MockUpstream> {
  const state: Omit<MockUpstream, 'url' | 'port' | 'close'> = {
    modes: new Map([['default', 'ok']]),
    requests: [],
    models: ['gpt-mock', 'shared-model', 'embed-mock'],
    delayMs: 0
  };
  const sockets = new Set<import('node:net').Socket>();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const raw = await readBody(req);
    let body: any = null;
    const ct = String(req.headers['content-type'] ?? '');
    if (ct.includes('json') && raw.length) {
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        body = null;
      }
    } else if (raw.length) body = { raw: raw.toString('latin1') };
    const key = keyOf(req);
    state.requests.push({ path: url.pathname, key, body, headers: req.headers });
    const mode = state.modes.get(key) ?? state.modes.get('default') ?? 'ok';
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));

    const json = (status: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };

    if (mode === 'hang') return; // never respond
    if (mode === 'fail500') return json(500, { error: { message: 'internal upstream failure' } });
    if (mode === 'fail429') return json(429, { error: { message: 'rate limited' } }, { 'retry-after': '2' });
    if (mode === 'quota') return json(429, { error: { message: 'You exceeded your current quota', type: 'insufficient_quota' } });
    if (mode === 'fail401') return json(401, { error: { message: 'invalid api key' } });
    if (mode === 'echoKey') return json(400, { error: { message: `Incorrect API key provided: ${key}` } });
    if (mode === 'fail400') return json(400, { error: { message: 'bad request: context_length_exceeded' } });

    const isAnthropic = url.pathname.startsWith('/anthropic');
    const path = isAnthropic ? url.pathname.slice('/anthropic'.length) : url.pathname;

    if (req.method === 'GET' && path === '/v1/models') {
      return json(200, { object: 'list', data: state.models.map((id) => ({ id, object: 'model', owned_by: name })) });
    }

    if (isAnthropic && path === '/v1/messages') {
      const text = `anthropic:${name}`;
      if (body?.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const ev = (event: string, data: any) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        ev('message_start', { type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 11, output_tokens: 0 } } });
        ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        for (const part of ['anthropic:', name]) ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } });
        ev('content_block_stop', { type: 'content_block_stop', index: 0 });
        ev('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} } });
        ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":' } });
        ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"Tehran"}' } });
        ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } });
        ev('message_stop', { type: 'message_stop' });
        return res.end();
      }
      return json(200, {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'text', text },
          { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Tehran' } }
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 11, output_tokens: 7 }
      });
    }

    if (path === '/v1/chat/completions') {
      const content = `hello from ${name}`;
      if (mode === 'badJson') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{not json');
      }
      if (body?.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (mode === 'slowFirstByte') await new Promise((r) => setTimeout(r, 300));
        const words = content.split(' ');
        for (let i = 0; i < words.length; i++) {
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { content: (i ? ' ' : '') + words[i] }, finish_reason: null }] })}\n\n`);
          await new Promise((r) => setTimeout(r, 5));
          if (mode === 'streamBreak' && i === 1) {
            res.socket?.destroy();
            return;
          }
        }
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        if (body?.stream_options?.include_usage) {
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      return json(200, {
        id: 'c1',
        object: 'chat.completion',
        created: 1,
        model: body?.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
      });
    }

    if (path === '/v1/embeddings') {
      return json(200, { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }], model: body?.model, usage: { prompt_tokens: 2, total_tokens: 2 } });
    }

    if (path === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(Buffer.from([1, 2, 3, 4]));
    }

    if (path === '/v1/audio/transcriptions') {
      const m = /name="model"\r\n\r\n([^\r]*)\r\n/.exec(body?.raw ?? '');
      return json(200, { text: `transcribed by ${m?.[1] ?? '?'}` });
    }

    json(404, { error: { message: `mock: unknown path ${path}` } });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  const mock: MockUpstream = Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      })
  });
  return mock;
}
