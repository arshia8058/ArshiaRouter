import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  /** Optional master key (hex/base64/any string >= 32 chars). If missing a key file is generated in dataDir. */
  secretKey?: string;
  adminUsername?: string;
  adminPassword?: string;
  /** Trust X-Forwarded-* headers (only enable behind a reverse proxy you control). */
  trustProxy: boolean;
  logLevel: string;
  /** Directory of the built panel. */
  webDir: string;
  /** Disable console logger (tests). */
  quiet: boolean;
  /** Version string shown in panel. */
  version: string;
}

function bool(v: string | undefined, def = false): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const root = process.cwd();
  const port = Number(env.PORT || env.SERVER_PORT || 3000);
  return {
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    host: env.HOST || '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR || path.join(root, 'data')),
    secretKey: env.ARSHIA_SECRET_KEY || undefined,
    adminUsername: env.ADMIN_USERNAME || undefined,
    adminPassword: env.ADMIN_PASSWORD || undefined,
    trustProxy: bool(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL || 'info',
    webDir: path.resolve(env.WEB_DIR || path.join(root, 'dist', 'web')),
    quiet: false,
    version: '1.0.0',
    ...overrides
  };
}
