import fs from 'node:fs';
import path from 'node:path';

// Replaced at build time by esbuild (scripts/package.mjs). Undefined when running from tsc output / vitest.
declare const __ARSHIA_BUNDLE__: boolean | undefined;
declare const __ARSHIA_VERSION__: string | undefined;

/** True when running from the single-file release bundle (index.js). */
export const isBundle: boolean = typeof __ARSHIA_BUNDLE__ !== 'undefined' && __ARSHIA_BUNDLE__ === true;

/**
 * Directory the app lives in. For the release bundle this is the folder holding index.js
 * (so ./data and ./public sit next to it no matter what the host's cwd is); in dev it is the cwd.
 */
export function appDir(): string {
  return isBundle ? __dirname : process.cwd();
}

let cachedVersion: string | null = null;
export function appVersion(): string {
  if (cachedVersion) return cachedVersion;
  if (typeof __ARSHIA_VERSION__ !== 'undefined' && __ARSHIA_VERSION__) return (cachedVersion = __ARSHIA_VERSION__);
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir(), 'package.json'), 'utf8'));
    cachedVersion = String(pkg.version || '0.0.0');
  } catch {
    cachedVersion = '0.0.0';
  }
  return cachedVersion;
}

/** Parses KEY=VALUE lines (# comments, optional quotes, optional `export`). */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    out[m[1]] = value;
  }
  return out;
}

/** Reads .env next to index.js without touching process.env ({} when missing). */
export function readDotEnv(file = path.join(appDir(), '.env')): Record<string, string> {
  try {
    return parseDotEnv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Minimal .env loader (KEY=VALUE per line, # comments, optional quotes). Existing environment
 * variables always win, so values set in the hosting panel override the file.
 */
export function loadDotEnv(file = path.join(appDir(), '.env')): string[] {
  const loaded: string[] = [];
  for (const [k, v] of Object.entries(readDotEnv(file))) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
      loaded.push(k);
    }
  }
  return loaded;
}
