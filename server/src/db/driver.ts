/**
 * Zero-native-dependency SQLite layer.
 *
 * Exposes the small subset of the better-sqlite3 API the app uses (prepare/run/get/all, exec, pragma,
 * transaction, close) on top of two interchangeable drivers:
 *
 *  - `node`  : the built-in `node:sqlite` module (Node 22.13+ / 23.4+ unflagged, or older 22.x with
 *              --experimental-sqlite). Real on-disk SQLite in WAL mode.
 *  - `sqljs` : sql.js (SQLite compiled to WebAssembly) for Node 20. The database lives in memory and is
 *              persisted to the same standard SQLite file with an atomic write (temp file + fsync + rename),
 *              debounced after writes and flushed synchronously on shutdown / process exit.
 *
 * Both drivers read and write the same file format, so moving a data folder between Node versions works.
 * Pick explicitly with DB_DRIVER=node|sqljs (default: auto = node:sqlite when available, else sql.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { appDir, isBundle } from '../runtime.js';

export type DriverName = 'node' | 'sqljs';

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface Statement {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): any;
  all(...params: unknown[]): any[];
}

export interface DB {
  readonly driver: DriverName;
  readonly file: string;
  prepare(sql: string): Statement;
  exec(sql: string): void;
  pragma(source: string, opts?: { simple?: boolean }): any;
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
  /** Persist pending changes now (no-op for node:sqlite). */
  flush(): void;
  /** Write a consistent copy of the whole database to `target` (must not be open elsewhere). */
  backupTo(target: string): void;
  close(): void;
}

export interface OpenOptions {
  driver?: 'auto' | DriverName;
  /** sql.js only: debounce before writing to disk (ms). */
  saveDelayMs?: number;
  /** sql.js only: never let unsaved changes get older than this (ms). */
  maxSaveDelayMs?: number;
}

// ---------------------------------------------------------------- helpers

type Params = { kind: 'none' } | { kind: 'pos'; values: unknown[] } | { kind: 'named'; values: Record<string, unknown> };

function norm(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && !ArrayBuffer.isView(v);
}

function parseParams(args: unknown[]): Params {
  if (args.length === 0) return { kind: 'none' };
  if (args.length === 1 && isPlainObject(args[0])) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args[0])) out[k] = norm(v);
    return { kind: 'named', values: out };
  }
  const flat = args.length === 1 && Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  return { kind: 'pos', values: flat.map(norm) };
}

function plain(row: any): any {
  return row == null ? undefined : { ...row };
}

const PRAGMA_ASSIGN = /^\s*[a-z_]+(\([^)]*\))?\s*=/i;

/** Nested transactions via savepoints, like better-sqlite3. */
function makeTransaction(exec: (sql: string) => void, state: { depth: number }, onCommit: () => void) {
  return function transaction<A extends unknown[], R>(fn: (...args: A) => R) {
    return (...args: A): R => {
      const depth = state.depth;
      const sp = `arshia_sp_${depth}`;
      exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
      state.depth++;
      try {
        const r = fn(...args);
        state.depth--;
        exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
        if (depth === 0) onCommit();
        return r;
      } catch (err) {
        state.depth--;
        try {
          exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
        } catch {
          /* ignore rollback errors, rethrow original */
        }
        throw err;
      }
    };
  };
}

function localRequire(): NodeRequire {
  return createRequire(import.meta.url);
}

let nodeSqliteCache: any | null | undefined;
/** Loads node:sqlite if this Node build has it unflagged; otherwise null. */
export function loadNodeSqlite(): any | null {
  if (nodeSqliteCache !== undefined) return nodeSqliteCache;
  const origEmit = process.emitWarning;
  // node:sqlite prints an ExperimentalWarning on first load; keep the console clean.
  (process as any).emitWarning = function (warning: any, ...rest: any[]) {
    const msg = typeof warning === 'string' ? warning : warning?.message;
    if (typeof msg === 'string' && /sqlite/i.test(msg)) return;
    return (origEmit as any).call(process, warning, ...rest);
  };
  try {
    const getBuiltin = (process as any).getBuiltinModule as ((id: string) => any) | undefined;
    const mod = getBuiltin ? getBuiltin('node:sqlite') : localRequire()('node:sqlite');
    nodeSqliteCache = mod && typeof mod.DatabaseSync === 'function' ? mod : null;
  } catch {
    nodeSqliteCache = null;
  } finally {
    process.emitWarning = origEmit;
  }
  return nodeSqliteCache;
}

// ---------------------------------------------------------------- node:sqlite

function openNode(file: string): DB {
  const mod = loadNodeSqlite();
  if (!mod) throw new Error('node:sqlite is not available in this Node.js version');
  const db = new mod.DatabaseSync(file);
  const cache = new Map<string, any>();
  const stmtFor = (sql: string) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  // node:sqlite rejects unknown named keys (better-sqlite3 ignores them), so keep only names used in the SQL
  const namesCache = new Map<string, Set<string>>();
  const namesFor = (sql: string) => {
    let n = namesCache.get(sql);
    if (!n) {
      n = new Set<string>();
      const noStrings = sql.replace(/'(?:[^']|'')*'/g, "''");
      for (const m of noStrings.matchAll(/[@:$]([A-Za-z_][A-Za-z0-9_]*)/g)) n.add(m[1]);
      namesCache.set(sql, n);
    }
    return n;
  };
  const call = (sql: string, method: 'run' | 'get' | 'all', p: Params) => {
    const s = stmtFor(sql);
    if (p.kind === 'none') return s[method]();
    if (p.kind === 'pos') return s[method](...p.values);
    const used = namesFor(sql);
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p.values)) if (used.has(k.replace(/^[@:$]/, ''))) o[k.replace(/^[@:$]/, '')] = v;
    return s[method](o);
  };
  const state = { depth: 0 };
  const exec = (sql: string) => db.exec(sql);
  let open = true;
  const api: DB = {
    driver: 'node',
    file,
    prepare(sql) {
      return {
        run: (...a) => {
          const r = call(sql, 'run', parseParams(a));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
        get: (...a) => plain(call(sql, 'get', parseParams(a))),
        all: (...a) => (call(sql, 'all', parseParams(a)) as any[]).map(plain)
      };
    },
    exec,
    pragma(source, opts) {
      const rows = db.prepare(`PRAGMA ${source}`).all();
      if (opts?.simple) return rows[0] ? Object.values(rows[0])[0] : undefined;
      return rows.map(plain);
    },
    transaction: makeTransaction(exec, state, () => undefined),
    flush() {
      /* writes are already on disk */
    },
    backupTo(target) {
      // VACUUM INTO produces a consistent, compacted snapshot even while WAL is in use
      fs.rmSync(target, { force: true });
      db.prepare('VACUUM INTO ?').run(target);
    },
    close() {
      if (!open) return;
      open = false;
      cache.clear();
      if (file !== ':memory:') {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
          // leave a plain rollback-journal file behind so the sql.js driver (Node 20) can open it too
          db.exec('PRAGMA journal_mode = DELETE');
        } catch {
          /* ignore */
        }
      }
      db.close();
      if (file !== ':memory:') releasePidFile(`${file}.lock`);
    }
  };
  if (file !== ':memory:') {
    // Not a lock for this driver (SQLite locks the file itself): it tells `node index.js --rollback --with-data`
    // that a live server still has the database open.
    writePidFile(`${file}.lock`);
    try {
      api.pragma('journal_mode = WAL');
    } catch {
      /* some network filesystems do not support WAL; the default journal still works */
    }
    api.pragma('synchronous = NORMAL');
    api.pragma('busy_timeout = 5000');
  }
  api.pragma('foreign_keys = ON');
  api.pragma('cache_size = -8000');
  return api;
}

// ---------------------------------------------------------------- sql.js (WASM)

let sqlJsPromise: Promise<any> | null = null;

function wasmPath(): string {
  const candidates: string[] = [];
  if (process.env.SQLJS_WASM) candidates.push(process.env.SQLJS_WASM);
  candidates.push(path.join(appDir(), 'sql-wasm.wasm'));
  if (!isBundle) {
    try {
      candidates.push(localRequire().resolve('sql.js/dist/sql-wasm.wasm'));
    } catch {
      /* not installed */
    }
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(`sql-wasm.wasm پیدا نشد (مسیرهای بررسی‌شده: ${candidates.join(' , ')})`);
}

async function loadSqlJs(): Promise<any> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const mod: any = await import('sql.js/dist/sql-wasm.js');
      const init = mod.default ?? mod;
      const wasmBinary = fs.readFileSync(wasmPath());
      return init({ wasmBinary });
    })();
    sqlJsPromise.catch(() => (sqlJsPromise = null));
  }
  return sqlJsPromise;
}

const openSqlJs = new Set<DB>();
let exitHookInstalled = false;
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // last line of defence: synchronous flush on any exit path that still runs JS
  process.on('exit', () => {
    for (const db of openSqlJs) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  });
}

function pidAlive(pid: number): boolean {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function writePidFile(lockFile: string) {
  try {
    fs.writeFileSync(lockFile, String(process.pid));
  } catch {
    /* informational only */
  }
}

function releasePidFile(lockFile: string) {
  try {
    if (fs.readFileSync(lockFile, 'utf8').trim() === String(process.pid)) fs.rmSync(lockFile, { force: true });
  } catch {
    /* already gone */
  }
}

function acquireLock(lockFile: string) {
  try {
    const prev = Number(fs.readFileSync(lockFile, 'utf8').trim());
    if (pidAlive(prev)) {
      throw new Error(
        `پایگاه داده در حال استفاده توسط پروسهٔ دیگری است (PID ${prev}). در حالت sql.js فقط یک نمونه از برنامه می‌تواند اجرا شود. ` +
          `اگر مطمئنید پروسهٔ دیگری اجرا نیست فایل ${lockFile} را حذف کنید.`
      );
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (!(e as NodeJS.ErrnoException).code) throw e;
    }
  }
  fs.writeFileSync(lockFile, String(process.pid));
}

function atomicWrite(file: string, data: Uint8Array) {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    let off = 0;
    while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dfd = fs.openSync(path.dirname(file), 'r');
    try {
      fs.fsyncSync(dfd);
    } finally {
      fs.closeSync(dfd);
    }
  } catch {
    /* directory fsync is not supported everywhere (e.g. Windows) */
  }
}

async function openSqlJsDb(file: string, opts: OpenOptions): Promise<DB> {
  const SQL = await loadSqlJs();
  const onDisk = file !== ':memory:';
  const lockFile = `${file}.lock`;
  if (onDisk) {
    if (fs.existsSync(`${file}-wal`) && fs.statSync(`${file}-wal`).size > 0) {
      throw new Error(
        `فایل ${file}-wal وجود دارد؛ یعنی دیتابیس آخرین بار با درایور node:sqlite (Node 22+) باز بوده و درست بسته نشده است. ` +
          'برای جلوگیری از از دست رفتن داده، یک بار برنامه را با Node 22.13 یا جدیدتر اجرا و به‌درستی متوقف کنید، سپس دوباره با Node 20 اجرا کنید.'
      );
    }
    acquireLock(lockFile);
  }
  let raw: any;
  try {
    raw = onDisk && fs.existsSync(file) && fs.statSync(file).size > 0 ? new SQL.Database(fs.readFileSync(file)) : new SQL.Database();
    raw.exec('PRAGMA journal_mode = MEMORY');
  } catch (e) {
    if (onDisk) fs.rmSync(lockFile, { force: true });
    throw e;
  }

  const saveDelay = opts.saveDelayMs ?? 300;
  const maxDelay = opts.maxSaveDelayMs ?? 2000;
  const cache = new Map<string, any>();
  const state = { depth: 0 };
  let open = true;
  let dirtySince = 0;
  let timer: NodeJS.Timeout | null = null;

  const save = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!onDisk || !dirtySince || state.depth > 0) return;
    const data: Uint8Array = raw.export();
    dirtySince = 0;
    atomicWrite(file, data);
  };
  const markDirty = () => {
    if (!onDisk) return;
    const now = Date.now();
    if (!dirtySince) dirtySince = now;
    if (state.depth > 0) return; // saved when the outermost transaction commits
    if (now - dirtySince >= maxDelay) {
      trySave();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(trySave, saveDelay);
    timer.unref();
  };
  const trySave = () => {
    try {
      save();
    } catch (e) {
      console.error(`[db] ذخیرهٔ دیتابیس روی دیسک ناموفق بود: ${(e as Error).message}`);
      // keep dirty so the next write / shutdown retries
      if (!dirtySince) dirtySince = Date.now();
    }
  };

  const stmtFor = (sql: string) => {
    let s = cache.get(sql);
    if (!s) {
      s = raw.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const bind = (s: any, p: Params) => {
    if (p.kind === 'pos') s.bind(p.values);
    else if (p.kind === 'named') {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p.values)) {
        if (/^[@:$]/.test(k)) o[k] = v;
        else {
          o['@' + k] = v;
          o[':' + k] = v;
          o['$' + k] = v;
        }
      }
      s.bind(o);
    }
  };
  const isInsert = /^\s*(INSERT|REPLACE)\b/i;
  let rowidStmt: any = null;
  const exec = (sql: string) => {
    raw.exec(sql);
  };

  const api: DB = {
    driver: 'sqljs',
    file,
    prepare(sql) {
      return {
        run: (...a) => {
          const s = stmtFor(sql);
          try {
            bind(s, parseParams(a));
            s.step();
          } finally {
            s.reset();
          }
          const changes = raw.getRowsModified();
          let lastInsertRowid = 0;
          if (isInsert.test(sql)) {
            rowidStmt ??= raw.prepare('SELECT last_insert_rowid()');
            try {
              rowidStmt.step();
              lastInsertRowid = Number(rowidStmt.get()[0]);
            } finally {
              rowidStmt.reset();
            }
          }
          markDirty();
          return { changes, lastInsertRowid };
        },
        get: (...a) => {
          const s = stmtFor(sql);
          try {
            bind(s, parseParams(a));
            return s.step() ? s.getAsObject() : undefined;
          } finally {
            s.reset();
          }
        },
        all: (...a) => {
          const s = stmtFor(sql);
          const out: any[] = [];
          try {
            bind(s, parseParams(a));
            while (s.step()) out.push(s.getAsObject());
          } finally {
            s.reset();
          }
          return out;
        }
      };
    },
    exec(sql) {
      exec(sql);
      markDirty();
    },
    pragma(source, opts) {
      const res = raw.exec(`PRAGMA ${source}`);
      if (PRAGMA_ASSIGN.test(source)) markDirty();
      const first = res[0];
      if (opts?.simple) return first && first.values[0] ? first.values[0][0] : undefined;
      if (!first) return [];
      return first.values.map((row: unknown[]) => Object.fromEntries(first.columns.map((c: string, i: number) => [c, row[i]])));
    },
    transaction: makeTransaction(exec, state, () => markDirty()),
    flush() {
      if (open) save();
    },
    backupTo(target) {
      if (!onDisk) throw new Error('backup of an in-memory sql.js database is not supported');
      save(); // the file on disk is always written atomically, so after a save it is a consistent snapshot
      const tmp = `${target}.tmp`;
      fs.copyFileSync(file, tmp);
      fs.renameSync(tmp, target);
    },
    close() {
      if (!open) return;
      try {
        save();
      } finally {
        open = false;
        openSqlJs.delete(api);
        for (const s of cache.values()) {
          try {
            s.free();
          } catch {
            /* ignore */
          }
        }
        cache.clear();
        try {
          rowidStmt?.free();
        } catch {
          /* ignore */
        }
        raw.close();
        if (onDisk) fs.rmSync(lockFile, { force: true });
      }
    }
  };
  api.pragma('foreign_keys = ON');
  dirtySince = 0;
  if (onDisk) {
    openSqlJs.add(api);
    installExitHook();
  }
  return api;
}

// ---------------------------------------------------------------- entry

export function resolveDriver(pref?: string): DriverName {
  const p = (pref || process.env.DB_DRIVER || 'auto').toLowerCase();
  if (p === 'sqljs' || p === 'sql.js' || p === 'wasm') return 'sqljs';
  if (p === 'node' || p === 'node:sqlite' || p === 'native') {
    if (!loadNodeSqlite()) throw new Error('DB_DRIVER=node انتخاب شده ولی node:sqlite در این نسخهٔ Node.js در دسترس نیست (Node 22.13+ لازم است).');
    return 'node';
  }
  return loadNodeSqlite() ? 'node' : 'sqljs';
}

export async function openRawDatabase(file: string, opts: OpenOptions = {}): Promise<DB> {
  const driver = resolveDriver(opts.driver === 'auto' ? undefined : opts.driver);
  return driver === 'node' ? openNode(file) : openSqlJsDb(file, opts);
}
