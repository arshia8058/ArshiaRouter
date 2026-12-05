/**
 * Tiny process supervisor + rollback CLI. Loaded before the server code, so it only uses Node built-ins.
 *
 *  node index.js                 → (release bundle) supervisor: spawns the real server as a child process.
 *                                   Child exit code 75 = "restart me" (after an in-panel update). If a freshly
 *                                   updated child dies or does not report ready in time, the app files of the
 *                                   pre-update backup are put back and the previous version is started again.
 *                                   Any other child exit ends the supervisor with the same code, so hosts that
 *                                   restart crashed processes keep doing so.
 *  node index.js --rollback      → put back the app files of the newest update backup and exit.
 *  ARSHIA_SUPERVISOR=0           → run the server directly in this process (no supervisor).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { appDir, isBundle, loadDotEnv, readDotEnv } from '../runtime.js';
import {
  RESTART_EXIT_CODE,
  listBackups,
  readState,
  restoreAppFromBackup,
  restoreDbFromBackup,
  updatePaths,
  writeState,
  type PendingUpdate,
  type UpdatePaths
} from './files.js';

export const READY_MESSAGE = 'arshia-ready';
const TRIAL_MS = Number(process.env.ARSHIA_UPDATE_TRIAL_MS) || 120_000;

function pathsFromEnv(): UpdatePaths {
  const root = appDir();
  return updatePaths(root, path.resolve(root, process.env.DATA_DIR || 'data'));
}

const truthy = (v: string | undefined) => ['1', 'true', 'on', 'yes'].includes((v ?? '').trim().toLowerCase());
const falsy = (v: string | undefined) => ['0', 'false', 'off', 'no'].includes((v ?? '').trim().toLowerCase());

/** Whether this process should become the supervisor instead of running the server itself. */
export function shouldSupervise(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv, fileEnv: Record<string, string> = readDotEnv()): boolean {
  if (env.ARSHIA_SUPERVISED === '1') return false; // we are the child
  const setting = env.ARSHIA_SUPERVISOR ?? fileEnv.ARSHIA_SUPERVISOR; // the host's env wins over .env, as everywhere
  if (falsy(setting) || argv.includes('--no-supervisor')) return false;
  const forced = truthy(setting);
  if (!isBundle && !forced) return false; // dev / tests run the server directly
  // Passenger (cPanel) loads the startup file into its own process and hands over a socket: never fork there
  if ((globalThis as any).PhusionPassenger || env.PASSENGER_APP_ENV || env.IN_PASSENGER) return false;
  const port = (env.PORT ?? fileEnv.PORT ?? '').trim();
  if (port && !/^\d+$/.test(port)) return false;
  if (!forced) {
    // only when index.js is the script node was started with (not require()d by another loader)
    try {
      const main = argv[1] ? fs.realpathSync(path.resolve(argv[1])) : '';
      if (main !== fs.realpathSync(path.join(appDir(), 'index.js'))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function runSupervisor(): void {
  // The child must see the host's environment exactly as given (it loads .env itself and needs to know
  // which values came from the file), so keep a copy before reading DATA_DIR from .env here.
  const hostEnv = { ...process.env };
  loadDotEnv();
  const paths = pathsFromEnv();
  const entry = path.join(appDir(), 'index.js');
  const log = (fa: string, en: string) => console.log(`[supervisor] ${fa}\n[supervisor] ${en}`);
  let child: ChildProcess | null = null;
  let stopping = false;
  let trial: PendingUpdate | null = null;
  let trialTimer: NodeJS.Timeout | null = null;
  const restarts: number[] = [];

  const rollback = (p: PendingUpdate, why: string) => {
    try {
      restoreAppFromBackup(paths, p.backupId);
      writeState(paths, {
        schema: 1,
        pending: null,
        lastResult: { ok: false, rolledBack: true, fromVersion: p.fromVersion, toVersion: p.toVersion, at: Date.now(), message: `نسخهٔ ${p.toVersion} اجرا نشد (${why})؛ نسخهٔ ${p.fromVersion} خودکار برگردانده شد.` }
      });
      log(`نسخهٔ ${p.toVersion} اجرا نشد (${why})؛ فایل‌های نسخهٔ ${p.fromVersion} برگردانده شد.`, `Version ${p.toVersion} failed to start (${why}); restored ${p.fromVersion} from backup ${p.backupId}.`);
      return true;
    } catch (e) {
      log(`بازگرداندن خودکار ناموفق بود: ${(e as Error).message}`, `Automatic rollback failed: ${(e as Error).message}`);
      return false;
    }
  };

  const start = () => {
    child = spawn(process.execPath, [...process.execArgv, entry, ...process.argv.slice(2)], {
      cwd: process.cwd(),
      env: { ...hostEnv, ARSHIA_SUPERVISED: '1' },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc']
    });
    const me = child;
    me.on('message', (m: any) => {
      if (m?.type !== READY_MESSAGE || me !== child) return;
      if (trial) {
        if (trialTimer) clearTimeout(trialTimer);
        trialTimer = null;
        log(`نسخهٔ ${m.version ?? '?'} با موفقیت اجرا شد.`, `Version ${m.version ?? '?'} is up.`);
        trial = null;
      }
    });
    me.on('error', (e) => {
      log(`اجرای پروسهٔ برنامه ناموفق بود: ${e.message}`, `Failed to start the server process: ${e.message}`);
      if (!me.pid) process.exit(1);
    });
    me.on('exit', (code, signal) => onExit(me, code, signal));
    if (trial) {
      trialTimer = setTimeout(() => {
        log(`نسخهٔ جدید در ${TRIAL_MS / 1000} ثانیه آماده نشد.`, `New version did not become ready within ${TRIAL_MS / 1000}s.`);
        me.kill('SIGTERM');
        setTimeout(() => me.exitCode === null && me.kill('SIGKILL'), 15_000).unref();
      }, TRIAL_MS);
    }
  };

  const onExit = (me: ChildProcess, code: number | null, signal: NodeJS.Signals | null) => {
    if (me !== child) return;
    if (trialTimer) clearTimeout(trialTimer);
    trialTimer = null;
    if (stopping) process.exit(code ?? 0);
    if (code === RESTART_EXIT_CODE) {
      const now = Date.now();
      restarts.push(now);
      while (restarts.length && now - restarts[0] > 60_000) restarts.shift();
      if (restarts.length > 5) {
        log('راه‌اندازی مجدد بیش از حد تکرار شد؛ ناظر متوقف می‌شود.', 'Too many restarts in a minute; supervisor exits.');
        process.exit(1);
      }
      trial = readState(paths).pending ?? null;
      log('راه‌اندازی مجدد برای اعمال به‌روزرسانی…', `Restarting${trial ? ` into ${trial.toVersion}` : ''}…`);
      setTimeout(start, 300);
      return;
    }
    if (trial) {
      const p = trial;
      trial = null;
      if (rollback(p, code !== null ? `خروج با کد ${code}` : `سیگنال ${signal}`)) {
        setTimeout(start, 300);
        return;
      }
    }
    process.exit(code ?? 1);
  };

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      stopping = true;
      if (!child || child.exitCode !== null) process.exit(0);
      child.kill(sig);
      setTimeout(() => process.exit(1), 25_000).unref();
    });
  }
  start();
}

/** `node index.js --rollback [backup-id] [--with-data] [--list]` */
export function runRollbackCli(argv: string[]): number {
  loadDotEnv();
  const paths = pathsFromEnv();
  const backups = listBackups(paths).filter((b) => b.hasApp);
  const print = (s: string) => console.log(s);
  if (argv.includes('--list') || !backups.length) {
    if (!backups.length) {
      print('هیچ پشتیبان به‌روزرسانی‌ای پیدا نشد. / No update backups found in ' + paths.backupsDir);
      return argv.includes('--list') ? 0 : 1;
    }
    print('پشتیبان‌های موجود / Available update backups (newest first):');
    for (const b of backups) print(`  ${b.id}   ${b.fromVersion} (قبل از ${b.toVersion})   ${new Date(b.createdAt).toISOString()}${b.db ? '   +db' : ''}`);
    return 0;
  }
  const i = argv.indexOf('--rollback');
  const wanted = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  const b = wanted ? backups.find((x) => x.id === wanted) : backups[0];
  if (!b) {
    print(`پشتیبان «${wanted}» پیدا نشد. / Backup not found. Use --rollback --list`);
    return 1;
  }
  const withData = argv.includes('--with-data');
  const dbFile = path.join(paths.dataDir, 'arshiarouter.db');
  if (withData) {
    try {
      const pid = Number(fs.readFileSync(`${dbFile}.lock`, 'utf8').trim());
      if (pid && pid !== process.pid) {
        process.kill(pid, 0);
        print('برنامه هنوز در حال اجراست؛ برای بازگرداندن دیتابیس ابتدا آن را متوقف کنید. / Stop the server before restoring the database.');
        return 1;
      }
    } catch {
      /* no lock or stale lock */
    }
  }
  try {
    restoreAppFromBackup(paths, b.id);
    if (withData) restoreDbFromBackup(paths, b.id, dbFile);
  } catch (e) {
    print(`بازگشت ناموفق بود: ${(e as Error).message}`);
    return 1;
  }
  writeState(paths, {
    schema: 1,
    pending: null,
    lastResult: { ok: true, rolledBack: true, fromVersion: b.toVersion, toVersion: b.fromVersion, at: Date.now(), message: `بازگشت دستی (CLI) به نسخهٔ ${b.fromVersion}${withData ? ' همراه با دیتابیس' : ''}.` }
  });
  print(`✓ فایل‌های برنامه به نسخهٔ ${b.fromVersion} برگشت${withData ? ' و دیتابیس از پشتیبان بازگردانده شد' : ' (دیتابیس دست نخورد)'}. اکنون برنامه را دوباره اجرا کنید.`);
  print(`✓ Rolled back app files to ${b.fromVersion}${withData ? ' and restored the database snapshot' : ' (database untouched)'} from ${b.id}. Start the server again now.`);
  return 0;
}
