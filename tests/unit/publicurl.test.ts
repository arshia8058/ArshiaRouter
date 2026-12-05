import { describe, expect, it, vi } from 'vitest';
import {
  choosePort,
  detectPlatform,
  discoverPublicIp,
  extractIp,
  isPublicIp,
  originFromRequest,
  parseHostValue,
  PublicUrlService,
  resolvePublicUrl,
  IP_ENDPOINTS
} from '../../server/src/services/publicurl.js';
import { loadConfig } from '../../server/src/config.js';
import { bannerLines, listeningLines, localUrlFor, readyLines } from '../../server/src/startup.js';

const okText = (t: string) => ({ ok: true, text: async () => t });

describe('port precedence', () => {
  it('PORT → SERVER_PORT → 3000', () => {
    expect(choosePort({})).toEqual({ port: 3000, source: 'default' });
    expect(choosePort({ SERVER_PORT: '24567' })).toEqual({ port: 24567, source: 'SERVER_PORT' });
    expect(choosePort({ PORT: '8080', SERVER_PORT: '8080' })).toMatchObject({ port: 8080, source: 'PORT', conflict: undefined });
    expect(choosePort({ PORT: '', SERVER_PORT: '25001' })).toMatchObject({ port: 25001, source: 'SERVER_PORT' });
    expect(choosePort({ PORT: '  ', SERVER_PORT: ' 25001 ' })).toMatchObject({ port: 25001, source: 'SERVER_PORT' });
  });
  it('reports a PORT / SERVER_PORT conflict but follows PORT', () => {
    expect(choosePort({ PORT: '3000', SERVER_PORT: '25001' })).toEqual({ port: 3000, source: 'PORT', conflict: { PORT: '3000', SERVER_PORT: '25001' } });
  });
  it('invalid numbers fall through; socket/pipe PORT is kept', () => {
    expect(choosePort({ PORT: '99999', SERVER_PORT: '25001' })).toMatchObject({ port: 25001, source: 'SERVER_PORT' });
    expect(choosePort({ PORT: '0' })).toMatchObject({ port: 3000, source: 'default' });
    expect(choosePort({ PORT: '/tmp/p.sock', SERVER_PORT: '25001' })).toMatchObject({ port: 0, socketPath: '/tmp/p.sock', source: 'PORT' });
    expect(choosePort({ SERVER_PORT: 'abc' })).toMatchObject({ port: 3000, source: 'default' });
  });
  it('loadConfig uses SERVER_PORT and binds 0.0.0.0 unless HOST is set', () => {
    const saved = { ...process.env };
    try {
      delete process.env.PORT;
      delete process.env.HOST;
      process.env.SERVER_PORT = '24567';
      let c = loadConfig();
      expect(c.port).toBe(24567);
      expect(c.portSource).toBe('SERVER_PORT');
      expect(c.host).toBe('0.0.0.0');
      process.env.HOST = '::';
      c = loadConfig();
      expect(c.host).toBe('::');
    } finally {
      process.env = saved;
    }
  });
});

describe('platform + helpers', () => {
  it('detects platforms', () => {
    expect(detectPlatform({ P_SERVER_UUID: 'x' })).toBe('pterodactyl');
    expect(detectPlatform({ RAILWAY_ENVIRONMENT: 'production' })).toBe('railway');
    expect(detectPlatform({ REPL_ID: 'x' })).toBe('replit');
    expect(detectPlatform({ RENDER: 'true' })).toBe('render');
    expect(detectPlatform({})).toBeNull();
  });
  it('public ip validation', () => {
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('2606:4700::1111')).toBe(true);
    for (const v of ['0.0.0.0', '127.0.0.1', '10.1.2.3', '172.18.0.2', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'example.com', '', 'not-an-ip'])
      expect(isPublicIp(v)).toBe(false);
  });
  it('extracts ip from each service format', () => {
    expect(extractIp(IP_ENDPOINTS[0], '93.184.216.34\n')).toBe('93.184.216.34');
    expect(extractIp(IP_ENDPOINTS[2], 'fl=1\nh=1.1.1.1\nip=93.184.216.34\nts=1\n')).toBe('93.184.216.34');
    expect(extractIp(IP_ENDPOINTS[1], '<html>blocked</html>')).toBeNull();
    expect(extractIp(IP_ENDPOINTS[0], '10.0.0.1')).toBeNull();
  });
  it('parses host values', () => {
    expect(parseHostValue('example.com', 25001)).toEqual({ origin: 'http://example.com:25001', path: '' });
    expect(parseHostValue('example.com', 80)).toEqual({ origin: 'http://example.com', path: '' });
    expect(parseHostValue('example.com:8443', 25001)).toEqual({ origin: 'http://example.com:8443', path: '' });
    expect(parseHostValue('https://ai.example.com/', 25001)).toEqual({ origin: 'https://ai.example.com', path: '' });
    expect(parseHostValue('https://ai.example.com/router/', 25001)).toEqual({ origin: 'https://ai.example.com', path: '/router' });
    expect(parseHostValue('2001:db8::5', 3000)).toEqual({ origin: 'http://[2001:db8::5]:3000', path: '' });
    expect(parseHostValue('bad host', 1)).toBeNull();
    expect(parseHostValue('https://u:p@x.com', 1)).toBeNull();
  });
  it('local URL never shows 0.0.0.0', () => {
    const c = loadConfig({ host: '0.0.0.0', basePath: '/r' });
    expect(localUrlFor(c, 25001)).toBe('http://127.0.0.1:25001/r/');
    expect(localUrlFor({ ...c, host: '::' }, 5)).toBe('http://127.0.0.1:5/r/');
    expect(localUrlFor({ ...c, host: '10.0.0.5' }, 5)).toBe('http://10.0.0.5:5/r/');
  });
});

describe('public URL resolver order', () => {
  const failFetch = vi.fn(async () => {
    throw new Error('offline');
  });
  const base = { port: 25001, basePath: '', fetch: failFetch as any, timeoutMs: 200 };

  it('FORCE_HOST beats everything', async () => {
    const r = await resolvePublicUrl({ ...base, env: { FORCE_HOST: 'forced.example', PUBLIC_BASE_URL: 'https://p.example', DOMAIN: 'd.example', SERVER_IP: '8.8.8.8' } });
    expect(r).toMatchObject({ source: 'FORCE_HOST', panelUrl: 'http://forced.example:25001/', apiBaseUrl: 'http://forced.example:25001/v1' });
  });
  it('PUBLIC_BASE_URL (with path) then DOMAIN', async () => {
    expect(await resolvePublicUrl({ ...base, basePath: '/router', env: { PUBLIC_BASE_URL: 'https://p.example/router', DOMAIN: 'd.example' } })).toMatchObject({
      source: 'PUBLIC_BASE_URL',
      panelUrl: 'https://p.example/router/',
      apiBaseUrl: 'https://p.example/router/v1'
    });
    expect(await resolvePublicUrl({ ...base, basePath: '/router', env: { PUBLIC_BASE_URL: 'https://p.example' } })).toMatchObject({ panelUrl: 'https://p.example/router/' });
    expect(await resolvePublicUrl({ ...base, env: { DOMAIN: 'https://d.example', SERVER_IP: '8.8.8.8' } })).toMatchObject({ source: 'DOMAIN', panelUrl: 'https://d.example/' });
  });
  it('platform domains', async () => {
    expect(await resolvePublicUrl({ ...base, env: { RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app' } })).toMatchObject({ source: 'RAILWAY_PUBLIC_DOMAIN', panelUrl: 'https://app.up.railway.app/' });
  });
  it('SERVER_IP (public) then P_SERVER_IP; private/0.0.0.0 skipped', async () => {
    expect(await resolvePublicUrl({ ...base, env: { SERVER_IP: '203.0.113.10' } })).toMatchObject({ source: 'SERVER_IP', panelUrl: 'http://203.0.113.10:25001/' });
    expect(await resolvePublicUrl({ ...base, env: { SERVER_IP: '0.0.0.0', P_SERVER_IP: '8.8.4.4' } })).toMatchObject({ source: 'P_SERVER_IP', panelUrl: 'http://8.8.4.4:25001/' });
    expect(await resolvePublicUrl({ ...base, env: { SERVER_IP: '172.18.0.5', PUBLIC_IP_DISCOVERY: 'false' } })).toMatchObject({ source: 'fallback' });
  });
  it('saved origin beats discovery', async () => {
    const f = vi.fn(async () => okText('8.8.8.8'));
    const r = await resolvePublicUrl({ ...base, fetch: f as any, env: {}, savedOrigin: 'https://saved.example' });
    expect(r).toMatchObject({ source: 'saved', panelUrl: 'https://saved.example/' });
    expect(f).not.toHaveBeenCalled();
  });
  it('discovery: first valid public ip wins, others aborted', async () => {
    const signals: AbortSignal[] = [];
    const f = vi.fn(async (url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      if (url.includes('ipify')) return okText('10.0.0.1'); // private → rejected
      if (url.includes('ifconfig')) return okText('93.184.216.34');
      return new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    });
    const r = await resolvePublicUrl({ ...base, fetch: f as any, env: {}, basePath: '/x' });
    expect(r).toMatchObject({ source: 'discovered', panelUrl: 'http://93.184.216.34:25001/x/', apiBaseUrl: 'http://93.184.216.34:25001/x/v1' });
    expect(f).toHaveBeenCalledTimes(3);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });
  it('discovery times out → 127.0.0.1 fallback with DOMAIN hint', async () => {
    const f = vi.fn((_u: string, init: { signal: AbortSignal }) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))));
    const t0 = Date.now();
    const r = await resolvePublicUrl({ ...base, fetch: f as any, env: {}, timeoutMs: 150 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.source).toBe('fallback');
    expect(r.panelUrl).toBe('http://127.0.0.1:25001/');
    expect(r.warning).toContain('DOMAIN');
  });
  it('PUBLIC_IP_DISCOVERY=false never calls out', async () => {
    const f = vi.fn(async () => okText('8.8.8.8'));
    const r = await resolvePublicUrl({ ...base, fetch: f as any, env: { PUBLIC_IP_DISCOVERY: 'false' } });
    expect(r.source).toBe('fallback');
    expect(f).not.toHaveBeenCalled();
  });
  it('discoverPublicIp returns null when every service fails', async () => {
    expect(await discoverPublicIp({ fetch: failFetch as any, timeoutMs: 100 })).toBeNull();
  });
});

describe('learning the origin from admin requests', () => {
  it('reads Host / X-Forwarded-Host / proto and ignores loopback', () => {
    expect(originFromRequest({ host: '203.0.113.10:25001' }, 'http')).toBe('http://203.0.113.10:25001');
    expect(originFromRequest({ host: 'x', 'x-forwarded-host': 'ai.example.com', 'x-forwarded-proto': 'https' }, 'http')).toBe('https://ai.example.com');
    expect(originFromRequest({ host: 'ai.example.com:443' }, 'https')).toBe('https://ai.example.com');
    expect(originFromRequest({ host: 'localhost:3000' }, 'http')).toBeNull();
    expect(originFromRequest({ host: '127.0.0.1:3000' }, 'http')).toBeNull();
    expect(originFromRequest({ host: 'evil.com/x' }, 'http')).toBeNull();
  });
  it('service persists and only replaces lower-ranked sources', () => {
    let stored: string | null = null;
    const svc = new PublicUrlService('', { load: () => stored, save: (o) => (stored = o) });
    svc.set({ origin: 'http://1.2.3.4:5', panelUrl: 'http://1.2.3.4:5/', apiBaseUrl: 'http://1.2.3.4:5/v1', source: 'discovered' });
    expect(svc.learn('https://ai.example.com')).toBe(true);
    expect(stored).toBe('https://ai.example.com');
    expect(svc.value?.source).toBe('learned');
    expect(svc.learn('https://ai.example.com')).toBe(false);
    svc.set({ origin: 'https://d.example', panelUrl: 'https://d.example/', apiBaseUrl: 'https://d.example/v1', source: 'DOMAIN' });
    svc.learn('https://other.example');
    expect(svc.value?.source).toBe('DOMAIN');
    expect(stored).toBe('https://other.example');
  });
});

describe('startup console', () => {
  it('prints banner, port source and full URLs, never 0.0.0.0', () => {
    const config = loadConfig({ port: 25001, portSource: 'SERVER_PORT', host: '0.0.0.0', basePath: '', dataDir: '/home/container/data' });
    const text = [
      ...bannerLines('1.0.1'),
      ...listeningLines(config, 25001, 'pterodactyl'),
      ...readyLines({
        config,
        publicUrl: { origin: 'http://203.0.113.10:25001', panelUrl: 'http://203.0.113.10:25001/', apiBaseUrl: 'http://203.0.113.10:25001/v1', source: 'SERVER_IP' },
        localUrl: localUrlFor(config, 25001),
        setupToken: 'TOKEN123',
        setupTokenFile: '/home/container/data/setup-token.txt',
        dbLabel: 'node:sqlite'
      })
    ].join('\n');
    expect(text).toContain('ArshiaRouter v1.0.1');
    expect(text).toContain('from SERVER_PORT');
    expect(text).toContain('Pterodactyl');
    expect(text).toContain('آدرس پنل:              http://203.0.113.10:25001/');
    expect(text).toContain('http://203.0.113.10:25001/v1');
    expect(text).toContain('Setup token: TOKEN123');
    expect(text).toContain('Local:     http://127.0.0.1:25001/');
    expect(text).not.toContain('0.0.0.0');
  });
  it('warns when PORT and SERVER_PORT differ', () => {
    const config = loadConfig({ port: 3000, portSource: 'PORT', portConflict: { PORT: '3000', SERVER_PORT: '25001' } });
    expect(listeningLines(config, 3000, null).join('\n')).toContain('PORT and SERVER_PORT differ');
  });
});
