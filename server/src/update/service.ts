import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/database.js';
import type { SecretBox } from '../security/crypto.js';
import type { LogService } from '../services/logging.js';
import type { SettingsService } from '../services/settings.js';
import { readZip, UpdateError } from './zip.js';
import { validatePackage, type PackageInfo } from './package.js';
import { isNewer } from './version.js';
import { DEFAULT_API_BASE, DEFAULT_REPO, MAX_PACKAGE_BYTES, REPO_RE, downloadAsset, fetchLatestRelease, type GithubOptions, type ReleaseInfo } from './github.js';
import {
  backupAppFiles,
  backupDir,
  cleanLeftovers,
  listBackups,
  newBackupId,
  protectedNames,
  pruneBackups,
  readBackupMeta,
  readState,
  restoreAppFromBackup,
  swapIntoApp,
  updatePaths,
  writeBackupMeta,
  writeStaging,
  writeState,
  type UpdatePaths,
  type UpdateResult
} from './files.js';

export type JobPhase = 'downloading' | 'verifying' | 'backing_up' | 'installing' | 'restarting' | 'failed';

export interface UpdateJob {
  kind: 'install' | 'rollback';
  source: 'github' | 'upload' | 'rollback';
  phase: JobPhase;
  version: string | null;
  received: number;
  total: number | null;
  message: string;
  error: string | null;
  startedAt: number;
  updatedAt: number;
}

export interface UpdateConfigView {
  repo: string;
  repoSource: 'env' | 'saved' | 'default';
  tokenSet: boolean;
  tokenSource: 'env' | 'saved' | null;
  tokenHint: string | null;
  autoCheck: boolean;
  checkIntervalHours: number;
}

interface StoredConfig {
  repo?: string;
  autoCheck?: boolean;
  tokenEnc?: string | null;
  tokenHint?: string | null;
}

interface StoredCheck {
  checkedAt: number;
  latest: ReleaseInfo | null;
  error: string | null;
  errorCode: string | null;
}

export interface RuntimeInfo {
  /** Running under ArshiaRouter's own supervisor (restart = respawn, automatic rollback on a failed start). */
  supervised: boolean;
  /** Best guess of the hosting environment, for the restart hint. */
  host: 'pterodactyl' | 'pm2' | 'passenger' | 'docker' | 'systemd' | 'unknown';
}

export interface UpdateServiceOptions {
  version: string;
  appDir: string;
  dataDir: string;
  dbFile: string;
  /** Self-update is only offered for the release bundle (or when forced in tests). */
  enabled: boolean;
  db: DB;
  box: SecretBox;
  logs: LogService;
  settings: SettingsService;
  env?: NodeJS.ProcessEnv;
  runtime?: RuntimeInfo;
  fetchImpl?: typeof fetch;
  checkIntervalMs?: number;
}

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CONFIG_KEY = 'update.config';
const CHECK_KEY = 'update.check';

export function detectRuntime(env: NodeJS.ProcessEnv = process.env): RuntimeInfo {
  const supervised = env.ARSHIA_SUPERVISED === '1' && typeof process.send === 'function';
  let host: RuntimeInfo['host'] = 'unknown';
  if (env.P_SERVER_UUID || env.P_SERVER_LOCATION || env.P_SERVER_ALLOCATION_LIMIT) host = 'pterodactyl';
  else if (env.pm_id !== undefined || env.PM2_HOME) host = 'pm2';
  else if ((globalThis as any).PhusionPassenger || env.PASSENGER_APP_ENV || env.IN_PASSENGER) host = 'passenger';
  else if (env.INVOCATION_ID) host = 'systemd';
  else if (fs.existsSync('/.dockerenv')) host = 'docker';
  return { supervised, host };
}

export class UpdateService {
  readonly paths: UpdatePaths;
  private job: UpdateJob | null = null;
  private checking: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private restartHandler: (() => void) | null = null;
  private readonly env: NodeJS.ProcessEnv;
  readonly runtime: RuntimeInfo;

  constructor(private readonly o: UpdateServiceOptions) {
    this.paths = updatePaths(o.appDir, o.dataDir);
    this.env = o.env ?? process.env;
    this.runtime = o.runtime ?? detectRuntime(this.env);
  }

  // ------------------------------------------------------------------ config

  private stored(): StoredConfig {
    try {
      return JSON.parse(this.o.settings.getState(CONFIG_KEY) || '{}') as StoredConfig;
    } catch {
      return {};
    }
  }

  private envRepo(): string | null {
    const v = this.env.UPDATE_REPO?.trim();
    return v ? v : null;
  }

  private envToken(): string | null {
    const v = this.env.UPDATE_GITHUB_TOKEN?.trim();
    return v ? v : null;
  }

  repo(): string {
    return this.envRepo() || this.stored().repo || DEFAULT_REPO;
  }

  /** Decrypted token (env wins). Never logged or returned by the API. */
  private token(): string | null {
    const e = this.envToken();
    if (e) return e;
    const enc = this.stored().tokenEnc;
    if (!enc) return null;
    try {
      return this.o.box.decrypt(enc);
    } catch {
      return null;
    }
  }

  configView(): UpdateConfigView {
    const s = this.stored();
    const envTok = this.envToken();
    return {
      repo: this.repo(),
      repoSource: this.envRepo() ? 'env' : s.repo ? 'saved' : 'default',
      tokenSet: !!(envTok || s.tokenEnc),
      tokenSource: envTok ? 'env' : s.tokenEnc ? 'saved' : null,
      tokenHint: envTok ? `…${envTok.slice(-4)}` : s.tokenEnc ? s.tokenHint ?? null : null,
      autoCheck: s.autoCheck !== false,
      checkIntervalHours: Math.round((this.o.checkIntervalMs ?? CHECK_INTERVAL_MS) / 3_600_000)
    };
  }

  /** token: undefined = keep, '' or null = remove, string = replace. */
  updateConfig(patch: { repo?: string; token?: string | null; autoCheck?: boolean }): UpdateConfigView {
    const s = this.stored();
    if (patch.repo !== undefined) {
      const r = patch.repo.trim();
      if (r && !REPO_RE.test(r)) throw new UpdateError('bad_repo', 'نام مخزن باید به شکل owner/repo باشد.');
      s.repo = r || undefined;
    }
    if (patch.token !== undefined) {
      const t = (patch.token ?? '').trim();
      if (t) {
        if (t.length > 400 || /\s/.test(t)) throw new UpdateError('bad_token', 'توکن نامعتبر است.');
        s.tokenEnc = this.o.box.encrypt(t);
        s.tokenHint = `…${t.slice(-4)}`;
      } else {
        s.tokenEnc = null;
        s.tokenHint = null;
      }
    }
    if (patch.autoCheck !== undefined) s.autoCheck = patch.autoCheck;
    this.o.settings.setState(CONFIG_KEY, JSON.stringify(s));
    const changed = [patch.repo !== undefined && 'repo', patch.token !== undefined && (patch.token ? 'token set' : 'token removed'), patch.autoCheck !== undefined && `autoCheck=${patch.autoCheck}`].filter(Boolean).join(', ');
    this.o.logs.event('info', 'update', `Updater settings changed (${changed || 'no change'})`);
    if (patch.repo !== undefined || patch.token !== undefined) this.o.settings.setState(CHECK_KEY, JSON.stringify({ checkedAt: 0, latest: null, error: null, errorCode: null }));
    this.schedule();
    return this.configView();
  }

  private gh(): GithubOptions {
    return {
      repo: this.repo(),
      token: this.token(),
      apiBase: this.env.UPDATE_API_BASE?.trim() || DEFAULT_API_BASE,
      userAgent: `ArshiaRouter/${this.o.version}`,
      fetchImpl: this.o.fetchImpl
    };
  }

  // ------------------------------------------------------------------ status

  private lastCheck(): StoredCheck {
    try {
      const c = JSON.parse(this.o.settings.getState(CHECK_KEY) || 'null');
      if (c && typeof c.checkedAt === 'number') return c as StoredCheck;
    } catch {
      /* ignore */
    }
    return { checkedAt: 0, latest: null, error: null, errorCode: null };
  }

  /** Why one-click install is unavailable here (null = available). */
  capability(): string | null {
    if (!this.o.enabled) return 'نصب از داخل پنل فقط در نسخهٔ نصب‌شده از فایل ZIP ریلیز فعال است (در حالت توسعه از git استفاده کنید).';
    try {
      fs.accessSync(this.paths.appDir, fs.constants.W_OK);
      const idx = path.join(this.paths.appDir, 'index.js');
      if (fs.existsSync(idx)) fs.accessSync(idx, fs.constants.W_OK);
    } catch {
      return `پوشهٔ برنامه (${this.paths.appDir}) قابل نوشتن نیست؛ دسترسی نوشتن بدهید یا ZIP را دستی Extract کنید.`;
    }
    try {
      fs.accessSync(this.paths.dataDir, fs.constants.W_OK);
    } catch {
      return 'پوشهٔ داده قابل نوشتن نیست؛ پشتیبان‌گیری پیش از به‌روزرسانی ممکن نیست.';
    }
    return null;
  }

  restartHint(): string {
    if (this.runtime.supervised) return 'برنامه زیر ناظر داخلی ArshiaRouter اجرا می‌شود: پس از نصب خودش دوباره بالا می‌آید و اگر نسخهٔ جدید اجرا نشود، نسخهٔ قبلی خودکار برگردانده می‌شود.';
    switch (this.runtime.host) {
      case 'pm2':
        return 'زیر PM2 اجرا می‌شود: پس از نصب، پروسه بسته و PM2 آن را دوباره اجرا می‌کند (autorestart باید روشن باشد).';
      case 'passenger':
        return 'زیر Passenger (cPanel) اجرا می‌شود: پس از نصب، پروسه بسته و با اولین درخواست بعدی نسخهٔ جدید اجرا می‌شود. اگر بالا نیامد در cPanel روی Restart بزنید.';
      case 'pterodactyl':
        return 'ناظر داخلی خاموش است: پس از نصب، پروسه بسته می‌شود. اگر هاست Auto-restart ندارد، از پنل هاست دکمهٔ Start را بزنید.';
      default:
        return 'ناظر داخلی خاموش است: پس از نصب، پروسه بسته می‌شود؛ اگر هاست/سرویس آن را خودکار اجرا نکند، دستی دوباره اجرا کنید (node index.js).';
    }
  }

  status() {
    const check = this.lastCheck();
    const state = readState(this.paths);
    const latest = check.latest;
    return {
      current: this.o.version,
      enabled: this.o.enabled,
      reason: this.capability(),
      runtime: { ...this.runtime, restartHint: this.restartHint() },
      config: this.configView(),
      check: { checkedAt: check.checkedAt || null, error: check.error, errorCode: check.errorCode },
      latest,
      newer: !!latest && isNewer(latest.version, this.o.version),
      installable: !!latest?.asset,
      maxUploadMb: Math.round(MAX_PACKAGE_BYTES / 1048576),
      job: this.job,
      lastResult: state.lastResult ?? null,
      backups: listBackups(this.paths).map((b) => ({ id: b.id, fromVersion: b.fromVersion, toVersion: b.toVersion, createdAt: b.createdAt, reason: b.reason, bytes: b.bytes, hasDb: !!b.db, canRollback: b.hasApp }))
    };
  }

  /** Lightweight info for the sidebar badge. */
  summary() {
    const c = this.lastCheck();
    return { available: !!c.latest && isNewer(c.latest.version, this.o.version), latest: c.latest?.version ?? null };
  }

  // ------------------------------------------------------------------ check

  async check(): Promise<void> {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      const prev = this.lastCheck();
      try {
        const latest = await fetchLatestRelease(this.gh());
        this.o.settings.setState(CHECK_KEY, JSON.stringify({ checkedAt: Date.now(), latest, error: null, errorCode: null } satisfies StoredCheck));
        if (isNewer(latest.version, this.o.version) && prev.latest?.version !== latest.version) {
          this.o.logs.event('info', 'update', `New version available: ${latest.version} (current ${this.o.version})`);
        }
      } catch (e) {
        const err = e instanceof UpdateError ? e : new UpdateError('check_failed', 'بررسی نسخهٔ جدید ناموفق بود.');
        // keep the last good result so a temporary outage does not hide an available update
        this.o.settings.setState(CHECK_KEY, JSON.stringify({ checkedAt: Date.now(), latest: prev.latest, error: err.message, errorCode: err.code } satisfies StoredCheck));
        throw err;
      }
    })();
    try {
      await this.checking;
    } finally {
      this.checking = null;
    }
  }

  start() {
    this.schedule();
  }

  private schedule() {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = this.firstTimer = null;
    if (!this.configView().autoCheck) return;
    const every = this.o.checkIntervalMs ?? CHECK_INTERVAL_MS;
    const run = () => {
      if (this.job) return;
      this.check().catch(() => undefined);
    };
    const since = Date.now() - this.lastCheck().checkedAt;
    this.firstTimer = setTimeout(run, since >= every ? 60_000 : every - since);
    this.firstTimer.unref();
    this.timer = setInterval(run, every);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = this.firstTimer = null;
  }

  // ------------------------------------------------------------------ install / rollback

  setRestartHandler(fn: () => void) {
    this.restartHandler = fn;
  }

  get busy(): boolean {
    return !!this.job && this.job.phase !== 'failed';
  }

  private setJob(patch: Partial<UpdateJob>) {
    if (!this.job) return;
    Object.assign(this.job, patch, { updatedAt: Date.now() });
  }

  private begin(kind: UpdateJob['kind'], source: UpdateJob['source'], version: string | null, message: string) {
    const reason = this.capability();
    if (reason) throw new UpdateError('unsupported', reason, 409);
    if (this.busy) throw new UpdateError('busy', 'یک به‌روزرسانی در حال انجام است؛ منتظر بمانید.', 409);
    const now = Date.now();
    this.job = { kind, source, phase: source === 'github' ? 'downloading' : 'verifying', version, received: 0, total: null, message, error: null, startedAt: now, updatedAt: now };
  }

  /** Starts installing the latest GitHub release. Returns at once; progress is in status().job. */
  startGithubInstall(opts: { version?: string; force?: boolean } = {}) {
    const latest = this.lastCheck().latest;
    if (!latest) throw new UpdateError('no_release', 'هنوز نسخهٔ جدیدی بررسی نشده است؛ ابتدا «بررسی به‌روزرسانی» را بزنید.', 409);
    if (opts.version && opts.version !== latest.version) throw new UpdateError('version_changed', 'نسخهٔ پیشنهادی تغییر کرده است؛ دوباره بررسی کنید.', 409);
    if (!latest.asset) throw new UpdateError('no_asset', `فایل ${`ArshiaRouter-v${latest.version}.zip`} در ریلیز پیدا نشد (ممکن است CI هنوز آن را نساخته باشد).`, 409);
    if (!isNewer(latest.version, this.o.version) && !opts.force) {
      throw new UpdateError('not_newer', `نسخهٔ ${latest.version} جدیدتر از نسخهٔ فعلی نیست. برای نصب دوباره، گزینهٔ تأیید را فعال کنید.`, 409);
    }
    this.begin('install', 'github', latest.version, `در حال دریافت نسخهٔ ${latest.version}…`);
    const gh = this.gh();
    const asset = latest.asset;
    this.o.logs.event('info', 'update', `Update to ${latest.version} started from GitHub (${gh.repo})${opts.force ? ' [forced]' : ''}`);
    void this.run(async () => {
      const buf = await downloadAsset(gh, asset, { onProgress: (p) => this.setJob({ received: p.received, total: p.total }) });
      return { buf, expected: latest.version };
    }, !!opts.force);
    return this.status();
  }

  /** Validates an uploaded release ZIP right away (errors are returned to the request), then installs it. */
  startUploadInstall(buf: Buffer, opts: { force?: boolean } = {}) {
    if (!buf?.length) throw new UpdateError('empty', 'فایلی دریافت نشد.');
    if (buf.length > MAX_PACKAGE_BYTES) throw new UpdateError('too_large', `حجم فایل بیش از ${Math.round(MAX_PACKAGE_BYTES / 1048576)}MB است.`);
    const reason = this.capability();
    if (reason) throw new UpdateError('unsupported', reason, 409);
    if (this.busy) throw new UpdateError('busy', 'یک به‌روزرسانی در حال انجام است؛ منتظر بمانید.', 409);
    const pkg = this.validate(buf, undefined, !!opts.force);
    this.begin('install', 'upload', pkg.version, `در حال نصب نسخهٔ ${pkg.version} از فایل بارگذاری‌شده…`);
    this.setJob({ received: buf.length, total: buf.length });
    this.o.logs.event('info', 'update', `Update to ${pkg.version} from uploaded ZIP started (${buf.length} bytes)${opts.force ? ' [forced]' : ''}`);
    void this.run(async () => pkg, !!opts.force);
    return this.status();
  }

  private validate(buf: Buffer, expected: string | undefined, force: boolean): PackageInfo {
    return validatePackage(readZip(buf), { currentVersion: this.o.version, expectedVersion: expected, allowDowngrade: force, protectedNames: protectedNames(this.paths) });
  }

  private async run(get: () => Promise<{ buf: Buffer; expected?: string } | PackageInfo>, force: boolean) {
    let backupId: string | null = null;
    let swapped = false;
    try {
      const got = await get();
      this.setJob({ phase: 'verifying', message: 'در حال بررسی اعتبار بسته…' });
      const pkg = 'files' in got ? got : this.validate(got.buf, got.expected, force);
      this.setJob({ version: pkg.version, phase: 'backing_up', message: 'در حال پشتیبان‌گیری از دیتابیس و فایل‌های فعلی…' });
      backupId = this.makeBackup(pkg.version, 'update', pkg);
      this.setJob({ phase: 'installing', message: 'در حال جایگزینی فایل‌ها…' });
      const staging = writeStaging(this.paths, pkg.files);
      swapped = true;
      swapIntoApp(this.paths, staging);
      this.finish(pkg.version, backupId, this.job!.source);
    } catch (e) {
      let restoreNote = '';
      if (swapped && backupId) {
        try {
          restoreAppFromBackup(this.paths, backupId);
          restoreNote = ' فایل‌های نسخهٔ فعلی از پشتیبان برگردانده شد.';
        } catch (re) {
          restoreNote = ` بازگرداندن خودکار هم ناموفق بود (${(re as Error).message}); از «node index.js --rollback» استفاده کنید.`;
        }
      }
      const msg = (e instanceof UpdateError ? e.message : `خطای غیرمنتظره: ${(e as Error).message}`) + restoreNote;
      this.setJob({ phase: 'failed', error: msg, message: 'به‌روزرسانی انجام نشد؛ نسخهٔ فعلی بدون تغییر ادامه می‌دهد.' });
      this.o.logs.event('error', 'update', `Update failed: ${msg}`);
    }
  }

  private makeBackup(toVersion: string, reason: 'update' | 'rollback', pkg?: PackageInfo): string {
    const id = newBackupId(this.o.version, reason);
    const dir = backupDir(this.paths, id);
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true, mode: 0o700 });
    let db: string | null = null;
    try {
      this.o.logs.flush();
      this.o.db.backupTo(path.join(dir, 'data', path.basename(this.o.dbFile)));
      try {
        fs.chmodSync(path.join(dir, 'data', path.basename(this.o.dbFile)), 0o600);
      } catch {
        /* ignore */
      }
      db = path.basename(this.o.dbFile);
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new UpdateError('backup_failed', `پشتیبان‌گیری از دیتابیس ناموفق بود (${(e as Error).message})؛ به‌روزرسانی انجام نشد.`, 500);
    }
    let app: string[];
    try {
      app = backupAppFiles(this.paths, dir, pkg?.topLevel ?? []);
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new UpdateError('backup_failed', `پشتیبان‌گیری از فایل‌های برنامه ناموفق بود (${(e as Error).message}).`, 500);
    }
    writeBackupMeta(dir, { schema: 1, id, fromVersion: this.o.version, toVersion, createdAt: Date.now(), reason, app, db });
    pruneBackups(this.paths, 3, [id]);
    return id;
  }

  private finish(toVersion: string, backupId: string, source: 'github' | 'upload' | 'rollback') {
    const st = readState(this.paths);
    writeState(this.paths, { ...st, schema: 1, pending: { fromVersion: this.o.version, toVersion, backupId, startedAt: this.job?.startedAt ?? Date.now(), source } });
    this.setJob({ phase: 'restarting', message: this.runtime.supervised ? 'نصب شد؛ برنامه در حال راه‌اندازی مجدد است…' : 'نصب شد؛ پروسه برای اجرای نسخهٔ جدید بسته می‌شود…' });
    this.o.logs.event('warn', 'update', `${source === 'rollback' ? 'Rolled back' : 'Installed'} ${toVersion} over ${this.o.version} (backup ${backupId}); restarting`);
    this.o.logs.flush();
    // give the panel a moment to read the "restarting" status before the server goes away
    setTimeout(() => {
      if (this.restartHandler) this.restartHandler();
      else this.o.logs.event('warn', 'update', 'No restart handler registered; restart the process manually');
    }, 1000).unref?.();
  }

  /** Puts the app files of an earlier update backup back in place and restarts. */
  startRollback(id: string) {
    const dir = backupDir(this.paths, id);
    const meta = readBackupMeta(dir);
    if (!meta || !fs.existsSync(path.join(dir, 'app', 'index.js'))) throw new UpdateError('backup_missing', 'این پشتیبان کامل نیست یا وجود ندارد.', 404);
    this.begin('rollback', 'rollback', meta.fromVersion, `در حال بازگشت به نسخهٔ ${meta.fromVersion}…`);
    this.o.logs.event('warn', 'update', `Rollback to ${meta.fromVersion} started (backup ${id})`);
    void (async () => {
      let newId: string | null = null;
      try {
        this.setJob({ phase: 'backing_up', message: 'پشتیبان از نسخهٔ فعلی…' });
        newId = this.makeBackup(meta.fromVersion, 'rollback');
        this.setJob({ phase: 'installing', message: 'در حال بازگرداندن فایل‌ها…' });
        restoreAppFromBackup(this.paths, id);
        this.finish(meta.fromVersion, newId, 'rollback');
      } catch (e) {
        const msg = (e as Error).message;
        this.setJob({ phase: 'failed', error: msg, message: 'بازگشت انجام نشد.' });
        this.o.logs.event('error', 'update', `Rollback failed: ${msg}`);
      }
    })();
    return this.status();
  }

  /** Called once at startup: records the outcome of an update that restarted into this process. */
  onBoot(): UpdateResult | null {
    if (!this.o.enabled) return null;
    cleanLeftovers(this.paths);
    const st = readState(this.paths);
    if (!st.pending) return null;
    const p = st.pending;
    const ok = p.toVersion === this.o.version;
    const result: UpdateResult = ok
      ? { ok: true, fromVersion: p.fromVersion, toVersion: p.toVersion, at: Date.now(), message: p.source === 'rollback' ? `بازگشت به نسخهٔ ${p.toVersion} انجام شد.` : `به‌روزرسانی از ${p.fromVersion} به ${p.toVersion} انجام شد.` }
      : { ok: false, fromVersion: p.fromVersion, toVersion: p.toVersion, at: Date.now(), message: `انتظار اجرای نسخهٔ ${p.toVersion} می‌رفت ولی نسخهٔ ${this.o.version} اجرا شد.` };
    writeState(this.paths, { schema: 1, pending: null, lastResult: result });
    this.o.logs.event(ok ? 'info' : 'warn', 'update', ok ? `${p.source === 'rollback' ? 'Rollback' : 'Update'} completed: ${p.fromVersion} → ${p.toVersion}` : `Update to ${p.toVersion} did not take effect; running ${this.o.version}`);
    return result;
  }

  dismissResult() {
    const st = readState(this.paths);
    if (st.lastResult) writeState(this.paths, { ...st, lastResult: null });
  }
}
