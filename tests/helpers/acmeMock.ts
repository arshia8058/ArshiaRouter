import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * "Acme" — a brand-new, deliberately NOT OpenAI-shaped API used for the Custom Provider acceptance test.
 *  - auth:     header `X-Acme-Token: <key>` (401 otherwise)
 *  - models:   GET  /api/v2/catalog          -> { result: { engines: [{ engine_id }] } }
 *  - generate: POST /api/v2/engines/:engine/generate
 *              body { engine, input: { conversation, prompt }, params: { max_len, temp }, live, tenant }
 *              -> { output: { text, stop }, meter: { in, out }, engine }
 *              live=true -> NDJSON lines { piece } ... { piece: "", final: true, stop, meter }
 *  - generate-sse: same but SSE `data: { piece }` ... `data: END`
 *  - compat:   POST /compat/x/chat?apikey=KEY  (OpenAI-shaped, key in query param)
 */
export interface AcmeMock {
  url: string;
  requests: Array<{ method: string; path: string; headers: http.IncomingHttpHeaders; body: any }>;
  close(): Promise<void>;
}

export async function startAcmeMock(token = 'acme-secret-123'): Promise<AcmeMock> {
  const requests: AcmeMock['requests'] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const u = new URL(req.url ?? '/', 'http://x');
      requests.push({ method: req.method ?? '', path: u.pathname + u.search, headers: req.headers, body });
      const send = (status: number, obj: any) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (u.pathname === '/compat/x/chat') {
        if (u.searchParams.get('apikey') !== token) return send(401, { error: { message: 'bad key' } });
        return send(200, { id: 'c1', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: `compat:${body.seed ?? ''}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } });
      }
      if (req.headers['x-acme-token'] !== token) return send(401, { problem: 'missing or wrong X-Acme-Token' });
      if (req.method === 'GET' && u.pathname === '/api/v2/catalog') return send(200, { result: { engines: [{ engine_id: 'acme-small' }, { engine_id: 'acme-large' }] } });
      const m = /^\/api\/v2\/engines\/([^/]+)\/(generate|generate-sse)$/.exec(u.pathname);
      if (req.method === 'POST' && m) {
        const engine = decodeURIComponent(m[1]);
        if (engine === 'acme-broken') return send(500, { problem: 'engine down' });
        const prompt = body?.input?.prompt ?? '';
        const words = ['Hello', ' from', ' ', engine, ': ', prompt];
        const meter = { in: 11, out: words.length };
        if (body?.live && m[2] === 'generate') {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          for (const w of words) res.write(JSON.stringify({ piece: w }) + '\n');
          res.end(JSON.stringify({ piece: '', final: true, stop: 'end', meter }) + '\n');
          return;
        }
        if (body?.live && m[2] === 'generate-sse') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const w of words) res.write(`data: ${JSON.stringify({ piece: w })}\n\n`);
          res.write(`data: ${JSON.stringify({ final: 'max_length', meter })}\n\n`);
          res.end('data: END\n\n');
          return;
        }
        return send(200, { output: { text: words.join(''), stop: 'end' }, meter, engine });
      }
      send(404, { problem: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((r) => server.close(() => r()))
  };
}

/** The provider definition an admin would type into the panel for Acme. */
export function acmeProvider(baseUrl: string, name = 'آکمه Acme ✨', stream: 'ndjson' | 'sse' = 'ndjson') {
  return {
    name,
    adapter: 'custom-http',
    baseUrl,
    apiKey: 'acme-secret-123',
    headers: { 'X-Client': 'arshiarouter-test', 'X-Signature': 'sig_9f8e7d6c5b4a39281706f5e4d3c2b1a0' },
    options: {
      authStyle: 'header',
      authHeaderName: 'X-Acme-Token',
      paths: { chat: stream === 'sse' ? '/api/v2/engines/{{model}}/generate-sse' : '/api/v2/engines/{{model}}/generate', models: '/api/v2/catalog' },
      extraBody: { tenant: 'team-7' },
      defaultModel: 'acme-small',
      custom: {
        requestTemplate: JSON.stringify({
          engine: '{{model}}',
          input: { conversation: '{{messages}}', prompt: '{{prompt}}', note: 'system={{system}}' },
          params: { max_len: '{{max_tokens}}', temp: '{{temperature}}' },
          live: '{{stream}}'
        }),
        response: { content: 'output.text', finishReason: 'output.stop', promptTokens: 'meter.in', completionTokens: 'meter.out', model: 'engine', error: 'problem' },
        models: { listPath: 'result.engines', idField: 'engine_id' },
        stream:
          stream === 'sse'
            ? { mode: 'sse', deltaPath: 'piece', finishReasonPath: 'final', promptTokensPath: 'meter.in', completionTokensPath: 'meter.out', doneValue: 'END' }
            : { mode: 'ndjson', deltaPath: 'piece', finishReasonPath: 'stop', promptTokensPath: 'meter.in', completionTokensPath: 'meter.out' }
      }
    }
  };
}
