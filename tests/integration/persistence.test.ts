import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockUpstream, type MockUpstream } from '../helpers/mockUpstream.js';
import { addModel, addProvider, chat, createKey, createTestApp } from '../helpers/testApp.js';

describe('persistence across restarts', () => {
  let up: MockUpstream;
  beforeAll(async () => {
    up = await startMockUpstream('A');
  });
  afterAll(async () => {
    await up.close();
  });

  it('keeps providers, keys (decryptable), models, aliases, api keys, settings and logs after restart', async () => {
    const t1 = await createTestApp();
    const dataDir = t1.dataDir;
    const pid = await addProvider(t1, 'persist', `${up.url}/v1`, ['sk-persist-key-9999']);
    await addModel(t1, pid, 'gpt-mock');
    await t1.admin('POST', '/api/admin/aliases', { name: 'my-alias', targets: ['persist/gpt-mock'] });
    await t1.admin('PUT', '/api/admin/router/settings', { strategy: 'least_latency', maxAttempts: 4 });
    const key = await createKey(t1, { name: 'persistent' });
    expect((await chat(t1, key.secret, { model: 'my-alias' })).status).toBe(200);
    await t1.close({ keepData: true }); // flushes logs, checkpoints WAL

    expect(fs.existsSync(`${dataDir}/arshiarouter.db`)).toBe(true);
    expect(fs.existsSync(`${dataDir}/secret.key`)).toBe(true);

    const t2 = await createTestApp({ dataDir });
    try {
      const providers = (await t2.admin('GET', '/api/admin/providers')).json;
      expect(providers[0].name).toBe('persist');
      expect((await t2.admin('GET', '/api/admin/router/settings')).json.strategy).toBe('least_latency');
      const r = await chat(t2, key.secret, { model: 'my-alias' });
      expect(r.status).toBe(200);
      expect(up.requests.at(-1)!.key).toBe('sk-persist-key-9999'); // decrypted with persisted master key
      const reqs = (await t2.admin('GET', '/api/admin/requests')).json;
      expect(reqs.total).toBe(2);
      const k = (await t2.admin('GET', '/api/admin/api-keys')).json.find((x: any) => x.name === 'persistent');
      expect(k.requestsTotal).toBe(2);
    } finally {
      await t2.close();
    }
  });
});

describe('backup and restore', () => {
  let up: MockUpstream;
  beforeAll(async () => {
    up = await startMockUpstream('A');
  });
  afterAll(async () => {
    await up.close();
  });

  it('exports with passphrase and restores into a fresh instance (merge + replace)', async () => {
    const src = await createTestApp();
    const pid = await addProvider(src, 'bk', `${up.url}/v1`, ['sk-backup-secret-0001']);
    await addModel(src, pid, 'gpt-mock', { priceInput: 1, priceOutput: 2 });
    await src.admin('POST', '/api/admin/aliases', { name: 'bk-alias', targets: ['bk/gpt-mock'] });
    const key = await createKey(src, { name: 'carry' });

    const noPass = await src.admin('POST', '/api/admin/backup/export', {});
    expect(noPass.json.secrets).toBeNull();
    expect(noPass.json.providers[0].keys[0].keyEnc).toBeNull();

    const exp = await src.admin('POST', '/api/admin/backup/export', { passphrase: 'backup-pass-123' });
    expect(exp.status).toBe(200);
    expect(exp.json.providers[0].keys[0].keyEnc).not.toContain('sk-backup-secret-0001');
    expect(exp.json.providers[0].keys[0].keyEnc.startsWith('v1:')).toBe(true);
    await src.close();

    const dst = await createTestApp();
    try {
      const badPrev = await dst.admin('POST', '/api/admin/backup/preview', { backup: exp.json, passphrase: 'wrong-pass' });
      expect(badPrev.json.valid).toBe(false);
      const prev = await dst.admin('POST', '/api/admin/backup/preview', { backup: exp.json, passphrase: 'backup-pass-123' });
      expect(prev.json.valid).toBe(true);
      expect(prev.json.secretsUnlocked).toBe(true);
      expect(prev.json.counts).toMatchObject({ providers: 1, keys: 1, models: 1, aliases: 1, apiKeys: 1 });

      const res = await dst.admin('POST', '/api/admin/backup/restore', { backup: exp.json, passphrase: 'backup-pass-123', mode: 'merge' });
      expect(res.json).toMatchObject({ ok: true, providers: 1, keys: 1, models: 1, aliases: 1, apiKeys: 1 });
      // the original client API key keeps working on the new instance
      const r = await chat(dst, key.secret, { model: 'bk-alias' });
      expect(r.status).toBe(200);
      expect(up.requests.at(-1)!.key).toBe('sk-backup-secret-0001');

      // merging again is idempotent (conflicts skipped)
      const again = await dst.admin('POST', '/api/admin/backup/restore', { backup: exp.json, passphrase: 'backup-pass-123', mode: 'merge' });
      expect(again.json.providers).toBe(0);

      const rep = await dst.admin('POST', '/api/admin/backup/restore', { backup: exp.json, passphrase: 'backup-pass-123', mode: 'replace' });
      expect(rep.json.providers).toBe(1);
      expect((await dst.admin('GET', '/api/admin/providers')).json).toHaveLength(1);

      const invalid = await dst.admin('POST', '/api/admin/backup/restore', { backup: { hello: 1 }, mode: 'merge' });
      expect(invalid.status).toBe(400);
    } finally {
      await dst.close();
    }
  });
});
