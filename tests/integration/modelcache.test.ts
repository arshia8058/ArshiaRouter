import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addModel, addProvider, createKey, createTestApp, type TestApp } from '../helpers/testApp.js';

/** 1.5.1 — model lists change whenever a provider is added; no client or proxy may cache them. */
describe('model list responses are uncacheable', () => {
  let t: TestApp;
  let key: string;
  beforeAll(async () => {
    t = await createTestApp();
    const p = await addProvider(t, 'cachep', 'http://127.0.0.1:9/v1', []);
    await addModel(t, p, 'some-model');
    key = (await createKey(t)).secret;
  });
  afterAll(() => t.close());

  for (const path of ['/v1/models', '/models', '/v1/models/some-model', '/models/some-model']) {
    it(`GET ${path} → Cache-Control: no-store`, async () => {
      const r = await fetch(`${t.baseUrl}${path}`, { headers: { authorization: `Bearer ${key}` } });
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-store');
    });
  }
});
