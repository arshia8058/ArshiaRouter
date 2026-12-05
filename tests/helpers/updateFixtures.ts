import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { crc32 } from '../../server/src/update/zip.js';

export interface RawEntry {
  name: string;
  data?: Buffer | string;
  method?: 0 | 8;
  symlink?: boolean;
  encrypted?: boolean;
  /** Corrupt the stored CRC. */
  badCrc?: boolean;
}

/** Hand-rolled ZIP writer so tests can produce archives real tools refuse to create (zip-slip names, symlinks…). */
export function makeZip(entries: RawEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const method = e.method ?? 8;
    const comp = method === 8 ? zlib.deflateRawSync(data) : data;
    const name = Buffer.from(e.name, 'utf8');
    const crc = e.badCrc ? (crc32(data) ^ 0xffff) >>> 0 : crc32(data);
    const flags = (e.encrypted ? 1 : 0) | 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(((e.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Files of a fake but structurally valid ArshiaRouter release. */
export function fakeRelease(version: string, opts: { name?: string; banner?: string; body?: string; extra?: RawEntry[]; omit?: string[]; prefix?: string } = {}): Buffer {
  const files: RawEntry[] = [
    { name: 'index.js', data: `/*! ${opts.banner ?? `ArshiaRouter v${version}`} | MIT */\n"use strict";${opts.body ?? `module.exports = ${JSON.stringify(version)};`}\n` },
    { name: 'package.json', data: JSON.stringify({ name: opts.name ?? 'arshiarouter', version, main: 'index.js' }) },
    { name: 'public/index.html', data: `<html>v${version}</html>` },
    { name: 'public/assets/app.js', data: `console.log(${JSON.stringify(version)})` },
    { name: 'sql-wasm.wasm', data: crypto.randomBytes(64), method: 0 },
    { name: 'README-INSTALL.md', data: `# ${version}` },
    ...(opts.extra ?? [])
  ].filter((f) => !opts.omit?.includes(f.name));
  return makeZip(files.map((f) => ({ ...f, name: (opts.prefix ?? '') + f.name })));
}

export interface MockGithub {
  url: string;
  storageUrl: string;
  /** Requests seen: path + whether an Authorization header was present. */
  seen: Array<{ path: string; auth: string | null; accept: string | null }>;
  setRelease(version: string, zip: Buffer, opts?: { digest?: string | null; size?: number }): void;
  token: string | null;
  close(): Promise<void>;
}

/**
 * Fake api.github.com: /repos/:o/:r/releases/latest and /repos/:o/:r/releases/assets/:id (302 → storage host).
 * When `token` is set the repo behaves as private: 404 without it, 401 with a wrong one.
 * The "storage" is served under a different host name (localhost vs 127.0.0.1) and rejects any Authorization header, like S3.
 */
export async function startMockGithub(repo = 'owner/repo', token: string | null = 'ghp_test_token'): Promise<MockGithub> {
  let release: any = null;
  let zip: Buffer = Buffer.alloc(0);
  const m: MockGithub = {
    url: '',
    storageUrl: '',
    seen: [],
    token,
    setRelease(version, z, o = {}) {
      zip = z;
      const digest = o.digest === undefined ? 'sha256:' + crypto.createHash('sha256').update(z).digest('hex') : o.digest;
      release = {
        tag_name: `v${version}`,
        name: `ArshiaRouter v${version}`,
        body: `## تغییرات ${version}\n- بهبودها`,
        draft: false,
        prerelease: false,
        published_at: '2026-12-05T10:00:00Z',
        html_url: `https://github.com/${repo}/releases/tag/v${version}`,
        assets: [
          {
            name: `ArshiaRouter-v${version}.zip`,
            state: 'uploaded',
            size: o.size ?? z.length,
            digest,
            url: `${m.url}/repos/${repo}/releases/assets/1`,
            browser_download_url: `https://github.com/${repo}/releases/download/v${version}/ArshiaRouter-v${version}.zip`
          }
        ]
      };
    },
    close: async () => undefined
  };
  const authOk = (req: http.IncomingMessage) => !m.token || req.headers.authorization === `Bearer ${m.token}`;
  const server = http.createServer((req, res) => {
    const auth = (req.headers.authorization as string) ?? null;
    m.seen.push({ path: req.url ?? '', auth, accept: (req.headers.accept as string) ?? null });
    const send = (code: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.url?.startsWith('/storage/')) {
      if (auth) return send(400, { message: 'Only one auth mechanism allowed' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(zip.length) });
      return res.end(zip);
    }
    if (m.token && auth && auth !== `Bearer ${m.token}`) return send(401, { message: 'Bad credentials' });
    if (!authOk(req)) return send(404, { message: 'Not Found' });
    if (req.url === `/repos/${repo}/releases/latest`) return release ? send(200, release) : send(404, { message: 'Not Found' });
    if (req.url === `/repos/${repo}/releases/assets/1`) {
      if (req.headers.accept !== 'application/octet-stream') return send(200, release.assets[0]);
      res.writeHead(302, { location: `${m.storageUrl}/storage/asset.zip?sig=abc` });
      return res.end();
    }
    send(404, { message: 'Not Found' });
  });
  await new Promise<void>((r) => server.listen(0, r)); // all interfaces: "localhost" may resolve to ::1
  const port = (server.address() as AddressInfo).port;
  m.url = `http://127.0.0.1:${port}`;
  m.storageUrl = `http://localhost:${port}`;
  m.close = () => new Promise<void>((r) => server.close(() => r()));
  return m;
}
