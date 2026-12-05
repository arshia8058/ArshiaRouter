import vm from 'node:vm';
import Module from 'node:module';
import { UpdateError } from './zip.js';
import { compareVersions, normalizeVersion } from './version.js';

/** Files every ArshiaRouter release ZIP must contain (at its root). */
export const REQUIRED_FILES = ['index.js', 'package.json', 'public/index.html', 'sql-wasm.wasm'];
export const PACKAGE_NAME = 'arshiarouter';

/** Top-level names an update may never write (user data, secrets, deps, our own scratch dirs). */
export const ALWAYS_PROTECTED = ['data', '.env', 'node_modules', '.git', '.arshia-update'];

export interface PackageInfo {
  version: string;
  /** Files keyed by their path relative to the app directory (a single wrapper folder is stripped). */
  files: Map<string, Buffer>;
  /** Distinct first path segments (what gets swapped into the app directory). */
  topLevel: string[];
  /** Total uncompressed bytes. */
  bytes: number;
}

export interface ValidateOptions {
  currentVersion: string;
  /** Version the GitHub release claims; the package must match it exactly. */
  expectedVersion?: string;
  /** Allow installing the same or an older version. */
  allowDowngrade?: boolean;
  /** Extra protected top-level names (e.g. a custom DATA_DIR inside the app directory). */
  protectedNames?: string[];
}

function stripWrapper(files: Map<string, Buffer>): Map<string, Buffer> {
  if (files.has('index.js')) return files;
  const firsts = new Set([...files.keys()].map((n) => n.split('/')[0]));
  if (firsts.size !== 1) return files;
  const [wrap] = [...firsts];
  if (!files.has(`${wrap}/index.js`)) return files;
  const out = new Map<string, Buffer>();
  for (const [n, d] of files) {
    const rel = n.slice(wrap.length + 1);
    if (rel) out.set(rel, d);
  }
  return out;
}

/**
 * Checks that a parsed ZIP really is an ArshiaRouter release: required files, package.json name/version,
 * version banner in the bundle, bundle parses as JavaScript, no protected paths, and the version rule.
 */
export function validatePackage(raw: Map<string, Buffer>, opts: ValidateOptions): PackageInfo {
  const files = stripWrapper(raw);
  const missing = REQUIRED_FILES.filter((f) => !files.has(f));
  if (missing.length) throw new UpdateError('package_invalid', `این فایل نسخهٔ ArshiaRouter نیست؛ فایل‌های لازم پیدا نشد: ${missing.join('، ')}`);

  const protectedNames = new Set([...ALWAYS_PROTECTED, ...(opts.protectedNames ?? [])].map((n) => n.toLowerCase()));
  for (const name of files.keys()) {
    const top = name.split('/')[0].toLowerCase();
    if (protectedNames.has(top) || top.startsWith('.arshia-update')) {
      throw new UpdateError('package_protected', `فایل ZIP شامل مسیر محافظت‌شدهٔ «${name.split('/')[0]}» است؛ به‌روزرسانی هرگز data/ یا .env را بازنویسی نمی‌کند.`);
    }
  }

  let pkg: any;
  try {
    pkg = JSON.parse(files.get('package.json')!.toString('utf8'));
  } catch {
    throw new UpdateError('package_invalid', 'package.json داخل ZIP قابل خواندن نیست.');
  }
  if (pkg?.name !== PACKAGE_NAME) throw new UpdateError('package_wrong_name', `نام بسته «${String(pkg?.name ?? '')}» است؛ فقط بستهٔ «${PACKAGE_NAME}» قابل نصب است.`);
  const version = normalizeVersion(pkg.version);
  if (!version) throw new UpdateError('package_invalid', `نسخهٔ package.json نامعتبر است: ${String(pkg.version)}`);
  if (opts.expectedVersion && normalizeVersion(opts.expectedVersion) !== version) {
    throw new UpdateError('version_mismatch', `نسخهٔ داخل ZIP (${version}) با نسخهٔ ریلیز (${normalizeVersion(opts.expectedVersion)}) یکی نیست.`);
  }

  const code = files.get('index.js')!.toString('utf8');
  if (!code.slice(0, 400).includes(`ArshiaRouter v${version}`)) {
    throw new UpdateError('version_mismatch', `index.js داخل ZIP متعلق به نسخهٔ ${version} نیست.`);
  }
  try {
    // compile only (never run) to catch a truncated or corrupted bundle
    new vm.Script(Module.wrap(code), { filename: 'index.js' });
  } catch (e) {
    throw new UpdateError('package_invalid', `index.js داخل ZIP قابل اجرا نیست: ${(e as Error).message.slice(0, 200)}`);
  }

  const cmp = compareVersions(version, opts.currentVersion);
  if (cmp <= 0 && !opts.allowDowngrade) {
    throw new UpdateError(
      cmp === 0 ? 'same_version' : 'older_version',
      cmp === 0
        ? `نسخهٔ ${version} همین الان نصب است. برای نصب دوباره، گزینهٔ «نصب دوباره/نسخهٔ قدیمی‌تر» را تأیید کنید.`
        : `نسخهٔ ${version} قدیمی‌تر از نسخهٔ فعلی (${opts.currentVersion}) است. برای بازگشت به نسخهٔ قدیمی‌تر، گزینهٔ «نصب دوباره/نسخهٔ قدیمی‌تر» را تأیید کنید.`,
      409
    );
  }

  let bytes = 0;
  for (const d of files.values()) bytes += d.length;
  const topLevel = [...new Set([...files.keys()].map((n) => n.split('/')[0]))].sort();
  return { version, files, topLevel, bytes };
}
