import { describe, expect, it } from 'vitest';
import { getPath, parsePath } from '../../server/src/adapters/jsonpath.js';
import { renderTemplate, templateVars, validateCustomConfig, mapCustomResponse, customHttpAdapter } from '../../server/src/adapters/customHttp.js';
import { buildUrl, isSecretHeader, validatePath } from '../../server/src/adapters/common.js';

describe('jsonpath', () => {
  const doc = { a: { b: [{ c: 1 }, { c: 2 }], 'x.y': 'dot' }, list: ['p', 'q'] };
  it('evaluates dotted, indexed, quoted and wildcard paths', () => {
    expect(getPath(doc, 'a.b[1].c')).toBe(2);
    expect(getPath(doc, '$.a.b.0.c')).toBe(1);
    expect(getPath(doc, 'a["x.y"]')).toBe('dot');
    expect(getPath(doc, 'a.b[*].c')).toEqual([1, 2]);
    expect(getPath(doc, 'list[5]')).toBeUndefined();
    expect(getPath(doc, 'missing.deep')).toBeUndefined();
  });
  it('refuses prototype keys and garbage', () => {
    expect(() => parsePath('a.__proto__')).toThrow();
    expect(() => parsePath('constructor.prototype')).toThrow();
    expect(() => parsePath('a[foo')).toThrow();
    expect(getPath({}, 'toString')).toBeUndefined();
  });
});

describe('custom http template', () => {
  it('substitutes typed placeholders and drops undefined keys', () => {
    const vars = templateVars({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hey' }] }], max_tokens: 9 }, 'm1', false);
    const out = renderTemplate('{"m":"{{model}}","p":"Q: {{prompt}}","n":"{{max_tokens}}","t":"{{temperature}}","s":"{{stream}}","arr":["{{temperature}}",1]}', vars);
    expect(out).toEqual({ m: 'm1', p: 'Q: hey', n: 9, s: false, arr: [1] });
  });
  it('validates configs', () => {
    expect(validateCustomConfig({ requestTemplate: '{"a":"{{nope}}"}', response: { content: 'x' } })).toHaveLength(1);
    expect(validateCustomConfig({ requestTemplate: '[]', response: { content: '' } }).length).toBeGreaterThan(1);
    expect(validateCustomConfig({ requestTemplate: '{}', response: { content: 'x' }, stream: { mode: 'sse' } })).toHaveLength(1);
  });
  it('maps responses and surfaces in-body errors', () => {
    const c = { requestTemplate: '{}', response: { content: 'out.parts', promptTokens: 'u.i', completionTokens: 'u.o', finishReason: 'why' } };
    const r = mapCustomResponse(c, { out: { parts: ['a', 'b'] }, u: { i: '3', o: 4 }, why: 'MAX_TOKENS' }, 'm');
    expect(r.choices[0].message.content).toBe('ab');
    expect(r.choices[0].finish_reason).toBe('length');
    expect(r.usage.total_tokens).toBe(7);
    expect(() => mapCustomResponse(c, { error: { message: 'quota' } }, 'm')).toThrow(/quota/);
  });
});

describe('custom http streaming', () => {
  const provider: any = {
    options: { custom: { requestTemplate: '{}', response: { content: 'text', error: 'problem' }, stream: { mode: 'ndjson', deltaPath: 'piece' } } }
  };
  const run = (body: string) => {
    const tr = customHttpAdapter.createStreamTranslator({ provider, apiKey: '', upstreamModel: 'm', streamUsage: false }, { endpoint: 'chat', model: 'x/m', stream: true, json: {} });
    const out = [...tr.push(Buffer.from(body)), ...tr.end()].join('');
    return { tr, out };
  };
  it('forwards a mid-stream upstream error to the client instead of ending with a normal "stop" + [DONE]', () => {
    const { tr, out } = run('{"piece":"Hel"}\n{"piece":"lo"}\n{"problem":"engine crashed"}\n');
    expect(tr.error()).toBe('engine crashed');
    expect(out).toContain('"content":"Hel"');
    expect(out).toContain('engine crashed');
    expect(out).not.toContain('"finish_reason":"stop"');
    expect(out).not.toContain('[DONE]');
  });
  it('still ends a clean stream with stop + [DONE]', () => {
    const { tr, out } = run('{"piece":"Hi"}\n');
    expect(tr.error()).toBeNull();
    expect(out).toContain('"finish_reason":"stop"');
    expect(out.endsWith('data: [DONE]\n\n')).toBe(true);
  });
});

describe('provider path/header helpers', () => {
  const p: any = { baseUrl: 'https://h.example/v1', options: { paths: { chat: '/models/{{model}}:generate' } }, headers: {} };
  it('builds urls with overrides, model substitution and query auth', () => {
    expect(buildUrl(p, 'chat', '/chat/completions', { key: 'k' }, 'gem/1')).toBe('https://h.example/v1/models/gem%2F1:generate?key=k');
    expect(buildUrl(p, 'models', '/models')).toBe('https://h.example/v1/models');
  });
  it('validates paths and detects secret headers', () => {
    expect(validatePath('/ok/path?x=1')).toBeNull();
    expect(validatePath('https://evil')).not.toBeNull();
    expect(validatePath('//evil.com/x')).not.toBeNull();
    expect(validatePath('/a/../b')).not.toBeNull();
    expect(isSecretHeader('X-Api-Key', 'abc')).toBe(true);
    expect(isSecretHeader('X-Title', 'My App')).toBe(false);
    expect(isSecretHeader('X-Whatever', 'sk9f8e7d6c5b4a39281706f5e4d3')).toBe(true);
  });
});
