/**
 * File-system side of the self-updater: update state, backups, staging and the atomic file swap.
 * Only Node built-ins are used here because the supervisor and the `--rollback` CLI load this module
 * without starting the server.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ALWAYS_PROTECTED } from './package.js';

/** Top-level names a release owns (used for backups even when a new package drops one of them). */
export const KNOWN_APP_ENTRIES = ['index.js', 'sql-wasm.wasm', 'package.json', 'public', 'README-INSTALL.md', 'LICENSE', 'NOTICE.md', '.env.example'];

/** Exit code a supervised child uses to ask the supervisor for a restart. */
export const RESTART_EXIT_CODE = 75;

export interface UpdatePaths {
  appDir: string;
  dataDir: string;
  /** <data>/updates — state.json lives here. */
  home: string;
  stateFile: string;
  /** <data>/backups — one folder per update: update-<fromVersion>-<timestamp>/ */
  backupsDir: string;
}

export function updatePaths(appDir: string, dataDir: string): UpdatePaths {
  const home = path.join(dataDir, 'updates');
  return { appDir: path.resolve(appDir), dataDir: path.resolve(dataDir), home, stateFile: path.join(home, 'state.json'), backupsDir: path.join(dataDir, 'backups') };
}

export interface PendingUpdate {
  fromVersion: string;
  toVersion: string;
  backupId: string;
  startedAt: number;
  source: 'github' | 'upload' | 'rollback';
}

export interface UpdateResult {
  ok: boolean;
  fromVersion: string;
  toVersion: string;
  at: number;
  rolledBack?: boolean;
  message?: string;
}

export interface UpdateState {
  schema: 1;
  pending?: PendingUpdate | null;
  lastResult?: UpdateResult | null;
}

export interface BackupMeta {
  schema: 1;
  id: string;
  fromVersion: string;
  toVersion: string;
  createdAt: number;
  reason: 'update' | 'rollback';
  app: string[];
  db: string | null;
}

export function inside(child: string, parent: string): boolean {
  const r = path.relative(parent, child);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
}

export function atomicWriteFile(file: string, data: string | Buffer, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function readState(p: UpdatePaths): UpdateState {
  try {
    const s = JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
    if (s && s.schema === 1) return s as UpdateState;
  } catch {
    /* missing or unreadable → empty */
  }
  return { schema: 1 };
}

export function writeState(p: UpdatePaths, s: UpdateState) {
  atomicWriteFile(p.stateFile, JSON.stringify(s, null, 2));
}

/** Top-level names in the app directory an update must never touch. */
export function protectedNames(p: UpdatePaths): string[] {
  const names = [...ALWAYS_PROTECTED];
  if (inside(p.dataDir, p.appDir)) names.push(path.relative(p.appDir, p.dataDir).split(path.sep)[0]);
  return names;
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
const safeVer = (v: string) => v.replace(/[^0-9A-Za-z.-]/g, '_');

export function newBackupId(fromVersion: string, reason: 'update' | 'rollback' = 'update'): string {
  return `${reason}-${safeVer(fromVersion)}-${stamp()}-${crypto.randomBytes(2).toString('hex')}`;
}

export function backupDir(p: UpdatePaths, id: string): string {
  if (!/^(update|rollback)-[0-9A-Za-z._-]+$/.test(id)) throw new Error('شناسهٔ پشتیبان نامعتبر است');
  const dir = path.join(p.backupsDir, id);
  if (!inside(dir, p.backupsDir)) throw new Error('شناسهٔ پشتیبان نامعتبر است');
  return dir;
}

/** Copies the current app files (never data/ or .env) into <backup>/app. Returns the names copied. */
export function backupAppFiles(p: UpdatePaths, dir: string, extraNames: string[] = []): string[] {
  const prot = new Set(protectedNames(p).map((n) => n.toLowerCase()));
  const names = [...new Set([...KNOWN_APP_ENTRIES, ...extraNames])].filter((n) => !prot.has(n.toLowerCase()) && !n.startsWith('.arshia-update'));
  const dest = path.join(dir, 'app');
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  const copied: string[] = [];
  for (const n of names) {
    const src = path.join(p.appDir, n);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(src);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    fs.cpSync(src, path.join(dest, n), { recursive: true, preserveTimestamps: true });
    copied.push(n);
  }
  return copied;
}

export function writeBackupMeta(dir: string, meta: BackupMeta) {
  atomicWriteFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}

export function readBackupMeta(dir: string): BackupMeta | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    return m && m.schema === 1 && Array.isArray(m.app) ? (m as BackupMeta) : null;
  } catch {
    return null;
  }
}

function dirSize(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) n += dirSize(f);
    else if (e.isFile()) n += fs.statSync(f).size;
  }
  return n;
}

export interface BackupInfo extends BackupMeta {
  bytes: number;
  hasApp: boolean;
}

/** Newest first. */
export function listBackups(p: UpdatePaths): BackupInfo[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(p.backupsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: BackupInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !/^(update|rollback)-/.test(e.name)) continue;
    const dir = path.join(p.backupsDir, e.name);
    const meta = readBackupMeta(dir);
    if (!meta || meta.id !== e.name) continue;
    let bytes = 0;
    try {
      bytes = dirSize(dir);
    } catch {
      /* ignore */
    }
    out.push({ ...meta, bytes, hasApp: fs.existsSync(path.join(dir, 'app', 'index.js')) });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** Keeps the newest `keep` backups (never deletes `except`). */
export function pruneBackups(p: UpdatePaths, keep = 3, except: string[] = []): string[] {
  const removed: string[] = [];
  for (const b of listBackups(p).slice(keep)) {
    if (except.includes(b.id)) continue;
    try {
      fs.rmSync(backupDir(p, b.id), { recursive: true, force: true });
      removed.push(b.id);
    } catch {
      /* ignore */
    }
  }
  return removed;
}

/** Writes package files into a fresh staging folder inside the app directory (same filesystem → atomic renames). */
export function writeStaging(p: UpdatePaths, files: Map<string, Buffer>): string {
  const staging = path.join(p.appDir, `.arshia-update-staging-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(staging, { recursive: true, mode: 0o755 });
  try {
    for (const [name, data] of files) {
      const target = path.resolve(staging, name);
      if (!inside(target, staging)) throw new Error(`unsafe path ${name}`); // defence in depth (zip.ts already checks)
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { mode: 0o644 });
    }
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }
  return staging;
}

/**
 * Moves every top-level entry of `staging` into the app directory. Files are replaced with a single
 * rename (atomic on POSIX); directories are swapped by moving the old one aside first. index.js goes last
 * so an interrupted swap never leaves a new entry point next to old assets. Always removes staging and
 * the set-aside copies. Throws on the first failure (the caller restores from the backup).
 */
export function swapIntoApp(p: UpdatePaths, staging: string): string[] {
  const prot = new Set(protectedNames(p).map((n) => n.toLowerCase()));
  const names = fs
    .readdirSync(staging)
    .filter((n) => !prot.has(n.toLowerCase()))
    .sort((a, b) => (a === 'index.js' ? 1 : b === 'index.js' ? -1 : a.localeCompare(b)));
  const trash = path.join(p.appDir, `.arshia-update-old-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(trash, { recursive: true });
  try {
    for (const n of names) {
      const src = path.join(staging, n);
      const dst = path.join(p.appDir, n);
      let dstStat: fs.Stats | null = null;
      try {
        dstStat = fs.lstatSync(dst);
      } catch {
        dstStat = null;
      }
      if (dstStat && (dstStat.isDirectory() || fs.lstatSync(src).isDirectory())) fs.renameSync(dst, path.join(trash, n));
      fs.renameSync(src, dst);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(trash, { recursive: true, force: true });
  }
  return names;
}

/** Leftover staging / set-aside folders from an interrupted update. */
export function cleanLeftovers(p: UpdatePaths) {
  try {
    for (const n of fs.readdirSync(p.appDir)) {
      if (n.startsWith('.arshia-update-staging-') || n.startsWith('.arshia-update-old-')) fs.rmSync(path.join(p.appDir, n), { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
}

/** Puts the app files of a backup back in place (data/ untouched). Returns the backup meta. */
export function restoreAppFromBackup(p: UpdatePaths, id: string): BackupMeta {
  const dir = backupDir(p, id);
  const meta = readBackupMeta(dir);
  const src = path.join(dir, 'app');
  if (!meta || !fs.existsSync(path.join(src, 'index.js'))) throw new Error(`پشتیبان ${id} کامل نیست (فایل‌های برنامه پیدا نشد).`);
  const staging = path.join(p.appDir, `.arshia-update-staging-${crypto.randomBytes(4).toString('hex')}`);
  fs.cpSync(src, staging, { recursive: true, preserveTimestamps: true });
  swapIntoApp(p, staging);
  return meta;
}

/** Restores the database snapshot of a backup. Only safe while the server is stopped (CLI). */
export function restoreDbFromBackup(p: UpdatePaths, id: string, dbFile: string) {
  const dir = backupDir(p, id);
  const meta = readBackupMeta(dir);
  if (!meta?.db) throw new Error(`پشتیبان ${id} شامل دیتابیس نیست.`);
  const snap = path.join(dir, 'data', meta.db);
  if (!fs.existsSync(snap)) throw new Error(`فایل دیتابیس پشتیبان پیدا نشد: ${snap}`);
  for (const f of [`${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
  const tmp = `${dbFile}.restore.tmp`;
  fs.copyFileSync(snap, tmp);
  fs.renameSync(tmp, dbFile);
}

/** Version string from an app directory's package.json (or null). */
export function readAppVersion(dir: string): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}
