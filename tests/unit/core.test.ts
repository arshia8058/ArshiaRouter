import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CircuitBreakers } from '../../server/src/router/circuit.js';
import { classifyHttpError, classifyNetworkError, parseRetryAfter } from '../../server/src/router/errors.js';
import { SlidingWindowLimiter, LoginGuard } from '../../server/src/security/ratelimit.js';
import { SseParser } from '../../server/src/adapters/sse.js';
import { isPrivateAddress, validateBaseUrl, createSafeLookup } from '../../server/src/security/ssrf.js';
import { SecretBox } from '../../server/src/security/crypto.js';
import { hashPassword, verifyPassword, passwordProblems } from '../../server/src/security/password.js';
import { readMultipartField, replaceMultipartField } from '../../server/src/adapters/multipart.js';
import { toAnthropicRequest, fromAnthropicResponse } from '../../server/src/adapters/anthropic.js';
import { modelAllowed } from '../../server/src/services/apikeys.js';
import { redact } from '../../server/src/services/logging.js';
import { HealthTracker } from '../../server/src/router/health.js';

describe('circuit breaker', () => {
  const cfg = { failureThreshold: 2, openMs: 100, maxOpenMs: 1000, halfOpenProbes: 1 };
  it('opens after threshold, half-opens after cool-down, closes on success', () => {
    const cb = new CircuitBreakers(() => cfg);
    const t = 1_000;
    cb.failure('a', 'x', t);
    expect(cb.state('a', t)).toBe('closed');
    cb.failure('a', 'x', t);
    expect(cb.state('a', t)).toBe('open');
    expect(cb.canAttempt('a', t + 50)).toBe(false);
    expect(cb.state('a', t + 100)).toBe('half_open');
    expect(cb.canAttempt('a', t + 100)).toBe(true);
    cb.begin('a');
    expect(cb.canAttempt('a', t + 101)).toBe(false); // probe limit
    cb.success('a');
    expect(cb.state('a')).toBe('closed');
  });
  it('re-opens with exponential back-off when a probe fails', () => {
    const cb = new CircuitBreakers(() => cfg);
    cb.failure('b', 'x', 0);
    cb.failure('b', 'x', 0);
    cb.state('b', 100);
    cb.begin('b');
    cb.failure('b', 'x', 100);
    expect(cb.snapshot('b', 100).openUntil).toBe(300); // 200ms
    expect(cb.snapshot('b', 100).trips).toBe(2);
  });
  it('trip forces open; reset closes', () => {
    const changes: string[] = [];
    const cb = new CircuitBreakers(() => cfg, (_id, from, to) => changes.push(`${from}>${to}`));
    cb.trip('c', 5000, 'auth');
    expect(cb.state('c')).toBe('open');
    cb.reset('c');
    expect(cb.state('c')).toBe('closed');
    expect(changes).toEqual(['closed>open', 'open>closed']);
  });
});

describe('error classification', () => {
  it('classifies statuses', () => {
    expect(classifyHttpError(500, '').kind).toBe('transient');
    expect(classifyHttpError(503, '').retrySame).toBe(true);
    expect(classifyHttpError(429, '{"error":{"message":"slow down"}}').kind).toBe('rate_limit');
    expect(classifyHttpError(429, '{"error":{"message":"You exceeded your current quota"}}').kind).toBe('quota');
    expect(classifyHttpError(402, '').kind).toBe('quota');
    expect(classifyHttpError(401, '').kind).toBe('auth');
    expect(classifyHttpError(404, '').kind).toBe('model_unavailable');
    const c = classifyHttpError(400, '{"error":{"message":"bad"}}');
    expect(c.kind).toBe('client');
    expect(c.failover).toBe(false);
    expect(c.message).toBe('bad');
  });
  it('parses retry-after and network errors', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(new Date(Date.now() + 10_000).toUTCString())).toBeGreaterThan(8000);
    expect(classifyNetworkError({ code: 'UND_ERR_HEADERS_TIMEOUT' }).status).toBe(504);
    expect(classifyNetworkError({ code: 'ECONNREFUSED' }).kind).toBe('transient');
    expect(classifyNetworkError({ code: 'ESSRF' }).kind).toBe('ssrf');
  });
});

describe('rate limiting', () => {
  it('sliding window limits per minute', () => {
    const l = new SlidingWindowLimiter(60_000);
    const t = 120_000;
    expect(l.tryHit('k', 2, t)).toBe(true);
    expect(l.tryHit('k', 2, t + 1)).toBe(true);
    expect(l.tryHit('k', 2, t + 2)).toBe(false);
    expect(l.tryHit('k', 2, t + 125_000)).toBe(true);
    expect(l.tryHit('x', 0, t)).toBe(true); // unlimited
  });
  it('login guard locks with exponential back-off', () => {
    const g = new LoginGuard(3, 1000, 10_000);
    g.fail('ip', 0);
    g.fail('ip', 0);
    expect(g.lockedFor('ip', 0)).toBe(0);
    g.fail('ip', 0);
    expect(g.lockedFor('ip', 0)).toBe(1000);
    g.fail('ip', 0);
    expect(g.lockedFor('ip', 0)).toBe(2000);
    g.success('ip');
    expect(g.lockedFor('ip', 0)).toBe(0);
  });
});

describe('SSE parser', () => {
  it('handles split chunks, CRLF, comments and multi-line data', () => {
    const p = new SseParser();
    const out = [
      ...p.push(Buffer.from('data: {"a":')),
      ...p.push(Buffer.from('1}\r\n\r\n: keep-alive\n\nevent: x\ndata: l1\ndata: l2\n\n')),
      ...p.push(Buffer.from('data: [DONE]\n')),
      ...p.end()
    ];
    expect(out).toEqual([{ event: undefined, data: '{"a":1}' }, { event: 'x', data: 'l1\nl2' }, { event: undefined, data: '[DONE]' }]);
  });
  it('handles multi-byte UTF-8 split across chunks', () => {
    const p = new SseParser();
    const buf = Buffer.from('data: سلام\n\n');
    const out = [...p.push(buf.subarray(0, 8)), ...p.push(buf.subarray(8))];
    expect(out[0].data).toBe('سلام');
  });
});

describe('SSRF protection', () => {
  it('detects private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '100.64.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it('validates URLs', () => {
    expect(() => validateBaseUrl('ftp://x.com', false)).toThrow();
    expect(() => validateBaseUrl('http://127.0.0.1:8080', false)).toThrow();
    expect(() => validateBaseUrl('http://[::1]/v1', false)).toThrow();
    expect(() => validateBaseUrl('http://localhost/v1', false)).toThrow();
    expect(() => validateBaseUrl('https://a:b@x.com', false)).toThrow();
    expect(validateBaseUrl('https://api.openai.com/v1', false).hostname).toBe('api.openai.com');
    expect(validateBaseUrl('http://127.0.0.1:11434/v1', true).port).toBe('11434');
  });
  it('safe lookup rejects hostnames resolving to private IPs', async () => {
    const lookup = createSafeLookup(() => false);
    const err = await new Promise<any>((resolve) => lookup('localhost', {}, (e) => resolve(e)));
    expect(err?.code).toBe('ESSRF');
    const allowed = createSafeLookup(() => true);
    const addr = await new Promise<any>((resolve) => allowed('localhost', {}, (_e, a) => resolve(a)));
    expect(typeof addr).toBe('string');
  });
});

describe('crypto', () => {
  it('AES-GCM round trip and tamper detection', () => {
    const box = new SecretBox(crypto.randomBytes(32));
    const enc = box.encrypt('sk-secret');
    expect(enc).not.toContain('sk-secret');
    expect(box.decrypt(enc)).toBe('sk-secret');
    expect(box.encrypt('sk-secret')).not.toBe(enc); // random IV
    const parts = enc.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => box.decrypt(parts.join(':'))).toThrow();
    const other = new SecretBox(crypto.randomBytes(32));
    expect(() => other.decrypt(enc)).toThrow();
  });
  it('scrypt password hashing', async () => {
    const h = await hashPassword('Correct-Horse-1');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Correct-Horse-1', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(passwordProblems('short')).not.toBeNull();
    expect(passwordProblems('alllowercaseletters')).not.toBeNull();
    expect(passwordProblems('Good-Password-1')).toBeNull();
  });
});

describe('multipart helpers', () => {
  it('reads and replaces the model field', () => {
    const b = 'XyZ';
    const body = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="model"\r\n\r\nalias-x\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\nBYTES\r\n--${b}--\r\n`);
    const ct = `multipart/form-data; boundary=${b}`;
    expect(readMultipartField(body, ct, 'model')).toBe('alias-x');
    const out = replaceMultipartField(body, ct, 'model', 'whisper-1');
    expect(readMultipartField(out, ct, 'model')).toBe('whisper-1');
    expect(out.toString()).toContain('BYTES');
  });
});

describe('anthropic translation', () => {
  it('maps OpenAI messages, tools, images to Anthropic format', () => {
    const out = toAnthropicRequest(
      {
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
          { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }] },
          { role: 'tool', tool_call_id: 't1', content: 'result' }
        ],
        tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }],
        tool_choice: 'required',
        max_tokens: 50,
        stop: 'END',
        temperature: 1.5
      },
      'claude-x'
    );
    expect(out.system).toBe('sys');
    expect(out.messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
    expect(out.messages[1].content[0]).toEqual({ type: 'tool_use', id: 't1', name: 'f', input: { a: 1 } });
    expect(out.messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 't1', content: 'result' });
    expect(out.tool_choice).toEqual({ type: 'any' });
    expect(out.stop_sequences).toEqual(['END']);
    expect(out.temperature).toBe(1);
    expect(out.max_tokens).toBe(50);
  });
  it('maps responses back', () => {
    const r = fromAnthropicResponse({ id: 'm', content: [{ type: 'text', text: 'hi' }], stop_reason: 'max_tokens', usage: { input_tokens: 2, output_tokens: 3 } }, 'alias');
    expect(r.choices[0]).toMatchObject({ message: { role: 'assistant', content: 'hi' }, finish_reason: 'length' });
    expect(r.usage.total_tokens).toBe(5);
    expect(r.model).toBe('alias');
  });
});

describe('misc', () => {
  it('model allow-list patterns', () => {
    expect(modelAllowed([], 'x')).toBe(true);
    expect(modelAllowed(['gpt-4o'], 'gpt-4o')).toBe(true);
    expect(modelAllowed(['openai/*'], 'openai/gpt-4o')).toBe(true);
    expect(modelAllowed(['openai/*'], 'anthropic/claude')).toBe(false);
    expect(modelAllowed(['*'], 'anything')).toBe(true);
  });
  it('redacts secrets from logs', () => {
    expect(redact('key sk-abcdefghijklmnop leaked')).toBe('key sk-*** leaked');
    expect(redact('Authorization: Bearer abcdefghijkl')).toContain('***');
    expect(redact('{"api_key":"abc123"}')).not.toContain('abc123');
  });
  it('health tracker scores', () => {
    const h = new HealthTracker();
    h.ok(1, 100);
    h.ok(2, 2000);
    h.fail(2);
    expect(h.score(1)).toBeGreaterThan(h.score(2));
  });
});
