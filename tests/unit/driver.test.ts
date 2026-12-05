import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadNodeSqlite, openRawDatabase, type DriverName } from '../../server/src/db/driver.js';
import { openDatabase, schemaVersion } from '../../server/src/db/database.js';
import { normalizeBasePath, parsePort, parseTrustProxy } from '../../server/src/config.js';
import { ensureWritableDataDir } from '../../server/src/datadir.js';

const drivers: DriverName[] = loadNodeSqlite() ? ['node', 'sqljs'] : ['sqljs'];
const dirs: string[] = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'arshia-drv-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe.each(drivers)('db driver %s', (driver) => {
  it('supports positional/named params, lastInsertRowid, changes and nested transactions', async () => {
    const db = await openRawDatabase(':memory:', { driver });
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT, b INTEGER)');
    const ins = db.prepare('INSERT INTO t(a, b) VALUES (?, ?)');
    expect(Number(ins.run('x', 1).lastInsertRowid)).toBe(1);
    expect(Number(db.prepare('INSERT INTO t(a, b) VALUES (@a, @b)').run({ a: 'y', b: 2, extra: 'ignored' }).lastInsertRowid)).toBe(2);
    expect(db.prepare('SELECT * FROM t WHERE id = ?').get(2)).toEqual({ id: 2, a: 'y', b: 2 });
    expect(db.prepare('SELECT * FROM t WHERE id = ?').get(99)).toBeUndefined();
    expect(db.prepare('UPDATE t SET b = b + 1').run().changes).toBe(2);
    const outer = db.transaction(() => {
      ins.run('in-outer', 3);
      try {
        db.transaction(() => {
          ins.run('in-inner', 4);
          throw new Error('boom');
        })();
      } catch {
        /* inner rolled back only */
      }
    });
    outer();
    expect(db.prepare('SELECT a FROM t ORDER BY id').all().map((r) => r.a)).toEqual(['x', 'y', 'in-outer']);
    expect(() => db.transaction(() => { ins.run('gone', 5); throw new Error('x'); })()).toThrow('x');
    expect(db.prepare('SELECT COUNT(*) c FROM t').get().c).toBe(3);
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    db.close();
  });

  it('persists to disk and survives reopen (migrations applied once)', async () => {
    const dir = tmp();
    const file = path.join(dir, 'x.db');
    const db = await openDatabase(file, { driver });
    db.prepare("INSERT INTO settings(key, value) VALUES ('k', '\"v\"')").run();
    db.close();
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readdirSync(dir).filter((f) => f.includes('.tmp-'))).toEqual([]);
    const db2 = await openDatabase(file, { driver });
    expect(db2.pragma('user_version', { simple: true })).toBe(schemaVersion());
    expect(db2.prepare("SELECT value FROM settings WHERE key = 'k'").get()).toEqual({ value: '"v"' });
    db2.close();
  });
});

describe('sql.js persistence', () => {
  it('saves debounced writes atomically without close, and flush() writes immediately', async () => {
    const dir = tmp();
    const file = path.join(dir, 'a.db');
    const db = await openRawDatabase(file, { driver: 'sqljs', saveDelayMs: 30 });
    db.exec('CREATE TABLE t (v TEXT)');
    db.prepare('INSERT INTO t VALUES (?)').run('one');
    await new Promise((r) => setTimeout(r, 120));
    fs.copyFileSync(file, path.join(dir, 'copy.db'));
    const copy = await openRawDatabase(path.join(dir, 'copy.db'), { driver: 'sqljs' });
    expect(copy.prepare('SELECT v FROM t').all()).toEqual([{ v: 'one' }]);
    copy.close();
    db.prepare('INSERT INTO t VALUES (?)').run('two');
    db.flush();
    fs.copyFileSync(file, path.join(dir, 'copy2.db'));
    const copy2 = await openRawDatabase(path.join(dir, 'copy2.db'), { driver: 'sqljs' });
    expect(copy2.prepare('SELECT COUNT(*) c FROM t').get().c).toBe(2);
    copy2.close();
    db.close();
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
  });

  it('refuses a data file locked by another live process', async () => {
    const dir = tmp();
    const file = path.join(dir, 'b.db');
    fs.writeFileSync(`${file}.lock`, String(process.ppid || 1));
    await expect(openRawDatabase(file, { driver: 'sqljs' })).rejects.toThrow(/پروسهٔ دیگری/);
    fs.writeFileSync(`${file}.lock`, '999999999'); // stale lock is taken over
    const db = await openRawDatabase(file, { driver: 'sqljs' });
    db.close();
  });

  it.runIf(!!loadNodeSqlite())('files are interchangeable between node:sqlite and sql.js', async () => {
    const dir = tmp();
    const file = path.join(dir, 'c.db');
    const a = await openDatabase(file, { driver: 'node' });
    a.prepare("INSERT INTO settings(key, value) VALUES ('from', 'node')").run();
    a.close();
    const b = await openDatabase(file, { driver: 'sqljs' });
    expect(b.prepare("SELECT value FROM settings WHERE key='from'").get()).toEqual({ value: 'node' });
    b.prepare("INSERT INTO settings(key, value) VALUES ('back', 'sqljs')").run();
    b.close();
    const c = await openDatabase(file, { driver: 'node' });
    expect(c.prepare('SELECT COUNT(*) n FROM settings').get().n).toBe(2);
    c.close();
  });
});

describe.skipIf(!loadNodeSqlite())('node:sqlite driver lock file', () => {
  // `node index.js --rollback --with-data` refuses to replace the database while <db>.lock names a live process.
  // The sql.js driver always wrote it; the node:sqlite driver did not, so the CLI swapped the DB (and deleted the
  // -wal file) under a running Node 22 server.
  it('records the owning pid in <db>.lock while open and removes it on close', async () => {
    const file = path.join(tmp(), 'arshiarouter.db');
    const db = await openDatabase(file, { driver: 'node' });
    expect(fs.readFileSync(`${file}.lock`, 'utf8').trim()).toBe(String(process.pid));
    db.close();
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
  });
});

describe('hosting config', () => {
  it('parses PORT as number or socket/pipe path', () => {
    expect(parsePort(undefined)).toEqual({ port: 3000 });
    expect(parsePort('8080')).toEqual({ port: 8080 });
    expect(parsePort('/tmp/passenger.sock')).toEqual({ port: 0, socketPath: '/tmp/passenger.sock' });
    expect(parsePort('\\\\.\\pipe\\abc').socketPath).toBe('\\\\.\\pipe\\abc');
  });
  it('normalizes BASE_PATH', () => {
    expect(normalizeBasePath(undefined)).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('router/')).toBe('/router');
    expect(normalizeBasePath('//a//b/')).toBe('/a/b');
    expect(() => normalizeBasePath('/a b')).toThrow();
  });
  it('parses TRUST_PROXY with a safe loopback default', () => {
    expect(parseTrustProxy(undefined)).toBe('loopback');
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('hops:2')).toBe(2);
    expect(parseTrustProxy('10.0.0.0/8,127.0.0.1')).toBe('10.0.0.0/8,127.0.0.1');
  });
  it('creates the data dir and reports unwritable dirs in Persian', () => {
    const dir = path.join(tmp(), 'nested', 'data');
    ensureWritableDataDir(dir);
    expect(fs.existsSync(dir)).toBe(true);
    if (process.getuid && process.getuid() !== 0) {
      fs.chmodSync(dir, 0o500);
      try {
        expect(() => ensureWritableDataDir(dir)).toThrow(/قابل نوشتن نیست/);
      } finally {
        fs.chmodSync(dir, 0o700);
      }
    }
  });
});
