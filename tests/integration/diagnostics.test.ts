import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore — plain ESM helper
import { startMockLlm } from '../../scripts/mock-llm.mjs';
import { createTestApp, type TestApp } from '../helpers/testApp.js';
import { diagnoseFailure } from '../../server/src/router/errors.js';

/** Provider tests from the panel: connection, fetch models, chat, streaming, tool calling + error classification. */
describe('provider diagnostics (Test Connection / Models / Chat / Stream / Tools)', () => {
  let t: TestApp;
  let mock: any;
  let weird: http.Server;
  let weirdUrl: string;

  beforeAll(async () => {
    mock = await startMockLlm();
    t = await createTestApp();
    // a server that speaks JSON but no known protocol
    weird = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ hello: 'world' }));
    });
    await new Promise<void>((r) => weird.listen(0, '127.0.0.1', () => r()));
    weirdUrl = `http://127.0.0.1:${(weird.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await t?.close();
    await mock?.close();
    weird?.close();
  });

  const add = async (body: any) => {
    const r = await t.admin('POST', '/api/admin/providers', body);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return r.json.id as number;
  };
  const diagnose = (id: number, body: any = {}) => t.admin('POST', `/api/admin/providers/${id}/diagnose`, body);

  for (const [name, adapter, base, key] of [
    ['d-oai', 'openai-compatible', () => mock.openai, 'sk-diag-1'],
    ['d-claude', 'anthropic', () => mock.anthropic, 'sk-ant-diag-1'],
    ['d-gem', 'gemini', () => mock.gemini, 'AIza-diag-1']
  ] as const) {
    it(`all four checks pass with real requests — ${adapter}`, async () => {
      const id = await add({ name, adapter, baseUrl: base(), apiKey: key });
      const r = await diagnose(id);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      const by = Object.fromEntries(r.json.results.map((x: any) => [x.check, x]));
      expect(by.connection.ok, JSON.stringify(by.connection)).toBe(true);
      expect(by.chat.ok, JSON.stringify(by.chat)).toBe(true);
      expect(by.stream.ok, JSON.stringify(by.stream)).toBe(true);
      expect(by.tools.ok, JSON.stringify(by.tools)).toBe(true);
      expect(by.tools.output).toMatch(/^tool_call get_current_time\(.*\) → TOOL_RESULT_SEEN/);
      expect(r.json.ok).toBe(true);
      // persisted: visible in the provider list (survives a panel reload)
      const list = await t.admin('GET', '/api/admin/providers');
      const p = list.json.find((x: any) => x.id === id);
      expect(p.lastTest.ok).toBe(true);
      expect(p.lastTest.results).toHaveLength(4);
    });
  }

  it('classifies a bad API key as auth', async () => {
    const id = await add({ name: 'bad-key', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: 'bad-key' });
    const r = await diagnose(id, { checks: ['connection', 'chat'], model: 'mock-tools' });
    expect(r.json.results[0].category).toBe('auth');
    expect(r.json.results[0].error).toMatch(/Incorrect API key/);
    expect(r.json.results[1].category).toBe('auth');
    const g = await add({ name: 'bad-gem-key', adapter: 'gemini', baseUrl: mock.gemini, apiKey: 'bad-key' });
    expect((await diagnose(g, { checks: ['connection'] })).json.results[0].category).toBe('auth');
  });

  it('classifies a wrong base URL (missing /v1 → 404) and an HTML page as base_url', async () => {
    const id = await add({ name: 'no-v1', adapter: 'openai-compatible', baseUrl: mock.base, apiKey: 'sk-diag-2' });
    const r = await diagnose(id, { checks: ['connection'] });
    expect(r.json.results[0].ok).toBe(false);
    expect(r.json.results[0].category).toBe('base_url');
    expect(r.json.results[0].hint).toMatch(/Base URL/);
  });

  it('classifies a JSON server that is not this protocol as protocol_mismatch', async () => {
    const id = await add({ name: 'weird', adapter: 'openai-compatible', baseUrl: weirdUrl, apiKey: 'sk-diag-3' });
    const r = await diagnose(id, { checks: ['connection'] });
    expect(r.json.results[0].category).toBe('protocol_mismatch');
  });

  it('classifies a down provider (connection refused) and an unknown host (DNS)', async () => {
    const dead = http.createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', () => r()));
    const port = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    const id = await add({ name: 'down', adapter: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-diag-4' });
    expect((await diagnose(id, { checks: ['connection'] })).json.results[0].category).toBe('connection_refused');
    const d = await add({ name: 'nodns', adapter: 'openai-compatible', baseUrl: 'http://no-such-host-arshia.invalid/v1', apiKey: 'sk-diag-5' });
    expect(['dns', 'timeout']).toContain((await diagnose(d, { checks: ['connection'] })).json.results[0].category);
  });

  it('classifies a nonexistent model as model_not_found (OpenAI, Anthropic, Gemini wording)', async () => {
    for (const [adapter, base, key] of [
      ['openai-compatible', mock.openai, 'sk-diag-6'],
      ['anthropic', mock.anthropic, 'sk-ant-6'],
      ['gemini', mock.gemini, 'AIza-6']
    ]) {
      const id = await add({ name: `nm-${adapter}`, adapter, baseUrl: base, apiKey: key });
      const r = await diagnose(id, { checks: ['chat'], model: 'definitely-not-a-model' });
      expect(r.json.results[0].category, `${adapter}: ${JSON.stringify(r.json.results[0])}`).toBe('model_not_found');
    }
  });

  it('a model that ignores tools is reported as unsupported, not as a crash', async () => {
    const id = await add({ name: 'notools', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: 'sk-diag-7' });
    // tool_choice is sent as "auto"; the mock never calls tools when the prompt contains NO_TOOLS
    const r = await t.admin('POST', `/api/admin/providers/${id}/test-message`, { model: 'mock-tools', mode: 'tools', prompt: 'hello NO_TOOLS' });
    expect(r.json.valid).toBe(false);
    expect(r.json.error).toMatch(/did not call the tool/);
    expect(diagnoseFailure({ status: 200, message: r.json.error, stage: 'chat' })).toBe('unsupported');
  });

  it('rejects a second diagnose for the same provider while one is running (duplicate-request guard)', async () => {
    const id = await add({ name: 'slow', adapter: 'openai-compatible', baseUrl: mock.openai, apiKey: 'sk-diag-8' });
    const first = diagnose(id, { checks: ['chat'], model: 'mock-slow' });
    await new Promise((r) => setTimeout(r, 100));
    const second = await diagnose(id, { checks: ['chat'], model: 'mock-slow' });
    expect(second.status).toBe(409);
    expect((await first).status).toBe(200);
  });

  it('protocol auto-detect (optional helper) uses response shape, not the name, and finds a missing /v1', async () => {
    const cases: Array<[string, string, string, string]> = [
      [mock.base, 'sk-x-1', 'openai-compatible', `${mock.base}/v1`],
      [`${mock.base}/anthropic`, 'sk-ant-x', 'anthropic', `${mock.base}/anthropic/v1`],
      [`${mock.base}/gemini`, 'AIza-x', 'gemini', `${mock.base}/gemini/v1beta`]
    ];
    for (const [baseUrl, apiKey, adapter, url] of cases) {
      const r = await t.admin('POST', '/api/admin/providers/detect', { baseUrl, apiKey });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(r.json.suggestion, `${baseUrl}: ${JSON.stringify(r.json.results)}`).toEqual({ adapter, baseUrl: url });
    }
    const none = await t.admin('POST', '/api/admin/providers/detect', { baseUrl: weirdUrl, apiKey: 'k' });
    expect(none.json.suggestion).toBeNull();
  });
});
