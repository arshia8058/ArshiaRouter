import net from 'node:net';
import { isPrivateAddress } from '../security/ssrf.js';

/**
 * Works out the address people should use to reach this instance (panel + /v1 API).
 *
 * The server binds 0.0.0.0, which is not an address anyone can open, so after listening we resolve a
 * public origin in this order:
 *   FORCE_HOST → PUBLIC_BASE_URL → DOMAIN → platform domain (Railway / Render / Replit)
 *   → SERVER_IP / P_SERVER_IP (Pterodactyl, when public) → origin saved from an earlier authenticated
 *   admin visit → public-IP discovery (ipify / ifconfig.me / 1.1.1.1 trace, raced) → 127.0.0.1 fallback.
 *
 * Discovery uses the plain global fetch with a short timeout: it never goes through the provider HTTP
 * client or its SSRF guard, and it runs after the server is already listening.
 */

export type PublicUrlSource =
  | 'FORCE_HOST'
  | 'PUBLIC_BASE_URL'
  | 'DOMAIN'
  | 'RAILWAY_PUBLIC_DOMAIN'
  | 'RENDER_EXTERNAL_URL'
  | 'REPLIT_DEV_DOMAIN'
  | 'SERVER_IP'
  | 'P_SERVER_IP'
  | 'saved'
  | 'learned'
  | 'discovered'
  | 'fallback';

export interface PublicUrl {
  /** scheme://host[:port] */
  origin: string;
  /** Full panel URL with trailing slash, e.g. http://1.2.3.4:24567/ or https://x.com/router/ */
  panelUrl: string;
  /** OpenAI-compatible base URL for clients: <panel>/v1 */
  apiBaseUrl: string;
  source: PublicUrlSource;
  /** Short human hint when the result is a guess (fallback). */
  warning?: string;
}

export type PortSource = 'PORT' | 'SERVER_PORT' | 'default';

export interface PortChoice {
  port: number;
  socketPath?: string;
  source: PortSource;
  /** Set when PORT and SERVER_PORT are both present and disagree. */
  conflict?: { PORT: string; SERVER_PORT: string };
}

export const DEFAULT_PORT = 3000;

function parsePortValue(raw: string | undefined): { port: number; socketPath?: string } | null {
  if (raw === undefined) return null;
  const t = raw.trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return n > 0 && n < 65536 ? { port: n } : null;
  }
  // Passenger / iisnode hand over a unix socket or Windows named pipe instead of a number
  return { port: 0, socketPath: t };
}

/** Port precedence: PORT (number or socket/pipe) → SERVER_PORT (Pterodactyl allocation) → 3000. */
export function choosePort(env: NodeJS.ProcessEnv = process.env): PortChoice {
  const p = parsePortValue(env.PORT);
  const sp = parsePortValue(env.SERVER_PORT);
  const conflict =
    p && sp && !p.socketPath && !sp.socketPath && p.port !== sp.port ? { PORT: String(env.PORT).trim(), SERVER_PORT: String(env.SERVER_PORT).trim() } : undefined;
  if (p) return { ...p, source: 'PORT', conflict };
  if (sp && !sp.socketPath) return { ...sp, source: 'SERVER_PORT' };
  return { port: DEFAULT_PORT, source: 'default' };
}

export type Platform = 'pterodactyl' | 'railway' | 'render' | 'replit' | null;

export function detectPlatform(env: NodeJS.ProcessEnv = process.env): Platform {
  if (env.P_SERVER_UUID || env.P_SERVER_LOCATION || env.P_SERVER_ALLOCATION_LIMIT) return 'pterodactyl';
  if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_PUBLIC_DOMAIN) return 'railway';
  if (env.RENDER || env.RENDER_EXTERNAL_URL) return 'render';
  if (env.REPL_ID || env.REPLIT_DEV_DOMAIN || env.REPL_SLUG) return 'replit';
  return null;
}

export const PLATFORM_LABEL: Record<Exclude<Platform, null>, string> = {
  pterodactyl: 'Pterodactyl (Bot-Hosting و هاست‌های مشابه)',
  railway: 'Railway',
  render: 'Render',
  replit: 'Replit'
};

/** A real, routable public IP (v4 or v6). */
export function isPublicIp(v: string | undefined | null): v is string {
  if (!v) return false;
  const ip = v.trim();
  if (!net.isIP(ip)) return false;
  return !isPrivateAddress(ip);
}

const HOST_RE = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*|[0-9a-fA-F:]+)(?::\d{1,5})?$/;

/** True for a syntactically valid host[:port]; no scheme, path or credentials. */
export function isValidHostPort(v: string): boolean {
  return v.length > 0 && v.length <= 260 && HOST_RE.test(v);
}

function hostOnly(hostPort: string): string {
  if (hostPort.startsWith('[')) return hostPort.slice(1, hostPort.indexOf(']'));
  const colons = (hostPort.match(/:/g) || []).length;
  if (colons > 1) return hostPort; // bare IPv6
  return hostPort.split(':')[0];
}

/** Loopback / unspecified hosts are never useful as a public address. */
export function isLocalHost(hostPort: string): boolean {
  const h = hostOnly(hostPort).toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '::' || h === '::1') return true;
  if (net.isIPv4(h) && (h.startsWith('127.') || h.startsWith('0.'))) return true;
  return false;
}

function bracketV6(host: string): string {
  return net.isIPv6(host) ? `[${host}]` : host;
}

/** http://host:port, leaving the port out when it is the scheme default. */
export function originFor(host: string, port: number | undefined, scheme: 'http' | 'https' = 'http'): string {
  const h = bracketV6(host);
  const dflt = scheme === 'https' ? 443 : 80;
  return port && port !== dflt ? `${scheme}://${h}:${port}` : `${scheme}://${h}`;
}

/**
 * Parse a user-supplied host value. Accepts "example.com", "example.com:8443", "1.2.3.4",
 * or a URL "https://example.com[:port][/path]". Returns origin (+ optional path) or null.
 */
export function parseHostValue(raw: string, port: number | undefined): { origin: string; path: string } | null {
  const v = raw.trim().replace(/\/+$/, '');
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      if (u.username || u.password || u.search || u.hash) return null;
      const path = u.pathname.replace(/\/+$/, '');
      return { origin: `${u.protocol}//${u.host}`, path };
    } catch {
      return null;
    }
  }
  if (!isValidHostPort(v)) return null;
  // explicit host:port (not a bare IPv6)
  if (/^\[.*\]:\d+$/.test(v) || (/:\d+$/.test(v) && (v.match(/:/g) || []).length === 1)) return { origin: `http://${v}`, path: '' };
  return { origin: originFor(v, port, 'http'), path: '' };
}

export function buildPublicUrl(origin: string, basePath: string, source: PublicUrlSource, extraPath = '', warning?: string): PublicUrl {
  const o = origin.replace(/\/+$/, '');
  const p = (extraPath || basePath || '').replace(/\/+$/, '');
  const panelUrl = `${o}${p}/`;
  return { origin: o, panelUrl, apiBaseUrl: `${o}${p}/v1`, source, ...(warning ? { warning } : {}) };
}

// ---------------- public-IP discovery ----------------

export const IP_ENDPOINTS = ['https://api.ipify.org?format=text', 'https://ifconfig.me/ip', 'https://1.1.1.1/cdn-cgi/trace'] as const;

type FetchLike = (url: string, init: { signal: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; text(): Promise<string> }>;

export function extractIp(url: string, body: string): string | null {
  let t = body.trim();
  if (url.includes('/cdn-cgi/trace')) {
    const m = /^ip=(.+)$/m.exec(body);
    t = m ? m[1].trim() : '';
  }
  return isPublicIp(t) ? t : null;
}

/** Race the lookup services; first valid public IP wins and the others are aborted. */
export async function discoverPublicIp(opts: { fetch?: FetchLike; timeoutMs?: number; endpoints?: readonly string[] } = {}): Promise<string | null> {
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  const timeoutMs = opts.timeoutMs ?? 3500;
  const endpoints = opts.endpoints ?? IP_ENDPOINTS;
  const controllers = endpoints.map(() => new AbortController());
  const timers = controllers.map((c) => {
    const t = setTimeout(() => c.abort(), timeoutMs);
    t.unref?.();
    return t;
  });
  try {
    return await Promise.any(
      endpoints.map(async (url, i) => {
        const res = await doFetch(url, { signal: controllers[i].signal, headers: { 'user-agent': 'ArshiaRouter', accept: 'text/plain' } });
        if (!res.ok) throw new Error(`HTTP error from ${url}`);
        const ip = extractIp(url, await res.text());
        if (!ip) throw new Error(`no public ip from ${url}`);
        return ip;
      })
    );
  } catch {
    return null;
  } finally {
    timers.forEach(clearTimeout);
    controllers.forEach((c) => c.abort());
  }
}

// ---------------- resolver ----------------

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  /** Listening port (0/undefined for socket mode, where no port is added). */
  port?: number;
  basePath?: string;
  /** Origin learned from an earlier authenticated admin visit. */
  savedOrigin?: string | null;
  fetch?: FetchLike;
  timeoutMs?: number;
}

function envFlagOff(v: string | undefined): boolean {
  return !!v && ['0', 'false', 'no', 'off', 'disable', 'disabled'].includes(v.trim().toLowerCase());
}

/** Resolve without any network access (everything except discovery). Returns null when discovery is needed. */
export function resolveStatic(o: ResolveOptions): PublicUrl | null {
  const env = o.env ?? process.env;
  const port = o.port || undefined;
  const base = o.basePath ?? '';

  const fromValue = (name: PublicUrlSource, raw: string | undefined, defaultScheme?: 'https'): PublicUrl | null => {
    if (!raw || !raw.trim()) return null;
    let v = raw.trim();
    if (defaultScheme && !/^https?:\/\//i.test(v)) v = `${defaultScheme}://${v}`;
    const parsed = parseHostValue(v, port);
    if (!parsed) return null;
    return buildPublicUrl(parsed.origin, base, name, parsed.path || '');
  };

  return (
    fromValue('FORCE_HOST', env.FORCE_HOST) ??
    fromValue('PUBLIC_BASE_URL', env.PUBLIC_BASE_URL) ??
    fromValue('DOMAIN', env.DOMAIN) ??
    fromValue('RAILWAY_PUBLIC_DOMAIN', env.RAILWAY_PUBLIC_DOMAIN, 'https') ??
    fromValue('RENDER_EXTERNAL_URL', env.RENDER_EXTERNAL_URL, 'https') ??
    fromValue('REPLIT_DEV_DOMAIN', env.REPLIT_DEV_DOMAIN, 'https') ??
    (port && isPublicIp(env.SERVER_IP) ? buildPublicUrl(originFor(env.SERVER_IP.trim(), port), base, 'SERVER_IP') : null) ??
    (port && isPublicIp(env.P_SERVER_IP) ? buildPublicUrl(originFor(env.P_SERVER_IP.trim(), port), base, 'P_SERVER_IP') : null) ??
    (o.savedOrigin && /^https?:\/\/[^/\s]+$/.test(o.savedOrigin) ? buildPublicUrl(o.savedOrigin, base, 'saved') : null)
  );
}

export const FALLBACK_WARNING =
  'آدرس عمومی پیدا نشد؛ متغیر DOMAIN یا PUBLIC_BASE_URL را تنظیم کنید. / Public address not found — set DOMAIN or PUBLIC_BASE_URL.';

export async function resolvePublicUrl(o: ResolveOptions): Promise<PublicUrl> {
  const env = o.env ?? process.env;
  const s = resolveStatic(o);
  if (s) return s;
  const port = o.port || undefined;
  const base = o.basePath ?? '';
  if (port && !envFlagOff(env.PUBLIC_IP_DISCOVERY)) {
    const ip = await discoverPublicIp({ fetch: o.fetch, timeoutMs: o.timeoutMs });
    if (ip) return buildPublicUrl(originFor(ip, port), base, 'discovered');
  }
  return buildPublicUrl(originFor('127.0.0.1', port), base, 'fallback', '', FALLBACK_WARNING);
}

// ---------------- learning from admin visits ----------------

/**
 * Origin the admin's browser used, from Host / X-Forwarded-Host and the forwarded protocol.
 * Only called for authenticated admin requests. Returns null for loopback / invalid values.
 */
export function originFromRequest(headers: Record<string, string | string[] | undefined>, protocol: string): string | null {
  const first = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h)?.split(',')[0]?.trim() || '';
  const host = first(headers['x-forwarded-host']) || first(headers.host);
  if (!host || !isValidHostPort(host) || isLocalHost(host)) return null;
  const fproto = first(headers['x-forwarded-proto']).toLowerCase();
  const scheme = fproto === 'https' || protocol === 'https' ? 'https' : 'http';
  let h = host.toLowerCase();
  if ((scheme === 'https' && h.endsWith(':443')) || (scheme === 'http' && h.endsWith(':80'))) h = h.replace(/:\d+$/, '');
  return `${scheme}://${h}`;
}

/** Sources that a learned admin origin is allowed to replace at runtime. */
const LEARNABLE_OVER: PublicUrlSource[] = ['saved', 'learned', 'discovered', 'fallback'];

/** Keeps the current public URL and the origin learned from admin visits (persisted via the callbacks). */
export class PublicUrlService {
  private current: PublicUrl | null = null;
  private saved: string | null;

  constructor(
    private readonly basePath: string,
    private readonly persist: { load(): string | null; save(origin: string): void }
  ) {
    this.saved = persist.load();
  }

  get savedOrigin(): string | null {
    return this.saved;
  }

  get value(): PublicUrl | null {
    return this.current;
  }

  set(v: PublicUrl) {
    this.current = v;
  }

  /** Record the origin of an authenticated admin request. Returns true when it was new. */
  learn(origin: string | null): boolean {
    if (!origin || origin === this.saved) return false;
    this.saved = origin;
    try {
      this.persist.save(origin);
    } catch {
      /* best effort */
    }
    if (!this.current || LEARNABLE_OVER.includes(this.current.source)) this.current = buildPublicUrl(origin, this.basePath, 'learned');
    return true;
  }
}
