import path from 'node:path';
import { appDir, appVersion, isBundle } from './runtime.js';
import { choosePort, type PortSource } from './services/publicurl.js';

/** Fastify `trustProxy` value: false, true, a hop count, or a list of trusted addresses/CIDRs/keywords. */
export type TrustProxy = boolean | number | string;

export interface AppConfig {
  /** TCP port. Ignored when `socketPath` is set. */
  port: number;
  /** Unix socket / named pipe path when the host passes a non-numeric PORT (Passenger, iisnode). */
  socketPath?: string;
  /** Which env var the port came from (PORT, SERVER_PORT for Pterodactyl, or the default). */
  portSource: PortSource;
  /** PORT and SERVER_PORT both set and different (we follow PORT). */
  portConflict?: { PORT: string; SERVER_PORT: string };
  host: string;
  /** URL prefix the app is mounted under, e.g. "/router" (normalized: leading slash, no trailing slash; "" for root). */
  basePath: string;
  dataDir: string;
  /** Optional master key (hex/base64/any string >= 32 chars). If missing a key file is generated in dataDir. */
  secretKey?: string;
  adminUsername?: string;
  adminPassword?: string;
  /** Which X-Forwarded-* senders to trust. Default "loopback": only a reverse proxy on the same machine. */
  trustProxy: TrustProxy;
  logLevel: string;
  /** Directory of the built panel. */
  webDir: string;
  /** Disable console logger (tests). */
  quiet: boolean;
  /** Version string shown in panel. */
  version: string;
  /** Database driver preference: auto | node | sqljs. */
  dbDriver: 'auto' | 'node' | 'sqljs';
  /** Folder holding index.js / public/ (what an in-panel update replaces). */
  appDir: string;
  /** In-panel self-update allowed (release bundle, or ARSHIA_SELF_UPDATE=1). */
  selfUpdate: boolean;
}

export function normalizeBasePath(v: string | undefined): string {
  if (!v) return '';
  let p = v.trim();
  if (!p || p === '/') return '';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!/^\/[A-Za-z0-9._~\-/%]*$/.test(p)) throw new Error(`BASE_PATH نامعتبر است: ${v}`);
  return p;
}

export function parseTrustProxy(v: string | undefined): TrustProxy {
  if (v === undefined || v.trim() === '') return 'loopback';
  const s = v.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'all'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'none'].includes(s)) return false;
  if (/^hops?:\d+$/.test(s)) return Number(s.split(':')[1]);
  return v.trim(); // e.g. "loopback", "127.0.0.1,10.0.0.0/8", "loopback,uniquelocal"
}

export function parsePort(raw: string | undefined): { port: number; socketPath?: string } {
  if (raw === undefined || raw.trim() === '') return { port: 3000 };
  const t = raw.trim();
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return { port: n >= 0 && n < 65536 ? n : 3000 };
  }
  // Passenger / iisnode may hand over a unix socket or Windows named pipe instead of a number
  return { port: 0, socketPath: t };
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const root = appDir();
  const pc = choosePort(env);
  const drv = (env.DB_DRIVER || 'auto').toLowerCase();
  return {
    port: pc.port,
    socketPath: pc.socketPath,
    portSource: pc.source,
    portConflict: pc.conflict,
    host: env.HOST?.trim() || '0.0.0.0',
    basePath: normalizeBasePath(env.BASE_PATH),
    dataDir: path.resolve(root, env.DATA_DIR || 'data'),
    secretKey: env.ARSHIA_SECRET_KEY || undefined,
    adminUsername: env.ADMIN_USERNAME || undefined,
    adminPassword: env.ADMIN_PASSWORD || undefined,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL || 'info',
    webDir: path.resolve(root, env.WEB_DIR || (isBundle ? 'public' : path.join('dist', 'web'))),
    quiet: false,
    version: appVersion(),
    dbDriver: drv === 'node' || drv === 'sqljs' ? drv : 'auto',
    appDir: root,
    selfUpdate: isBundle || env.ARSHIA_SELF_UPDATE === '1',
    ...overrides
  };
}
