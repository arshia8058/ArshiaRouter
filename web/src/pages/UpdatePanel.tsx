import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useApi } from '../lib/hooks';
import { ApiError, get, post, put, withBase } from '../lib/api';
import { ago, bytes, dateTime } from '../lib/format';
import { Badge, Button, Card, Field, Input, Toggle, cx, useConfirm, useToast } from '../components/ui';
import { Icon } from '../components/icons';

const PHASES: Record<string, string> = {
  downloading: 'دریافت از GitHub',
  verifying: 'بررسی اعتبار بسته',
  backing_up: 'پشتیبان‌گیری',
  installing: 'جایگزینی فایل‌ها',
  restarting: 'راه‌اندازی مجدد',
  failed: 'ناموفق'
};
const STEPS = ['downloading', 'verifying', 'backing_up', 'installing', 'restarting'];

function uploadZip(file: File, force: boolean, onProgress: (p: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', withBase(`/api/admin/update/upload${force ? '?force=1' : ''}`));
    xhr.setRequestHeader('content-type', 'application/zip');
    xhr.setRequestHeader('x-arshia-csrf', '1');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data?.error || `خطای ${xhr.status}`, data?.code));
    };
    xhr.onerror = () => reject(new ApiError(0, 'ارتباط با سرور برقرار نشد'));
    xhr.send(file);
  });
}

/** Settings → System: in-panel updater (check GitHub releases, install, upload a ZIP, roll back). */
export function UpdatePanel() {
  const toast = useToast();
  const confirm = useConfirm();
  const [fast, setFast] = useState(false);
  const { data: s, reload, error } = useApi<any>('/api/admin/update/status', { interval: fast ? 1000 : 60_000 });
  const [checking, setChecking] = useState(false);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [upPct, setUpPct] = useState<number | null>(null);
  const [restart, setRestart] = useState<{ since: number; sawDown: boolean; from: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const job = s?.job;
  const active = !!job && job.phase !== 'failed';
  useEffect(() => setFast(active), [active]);

  // after "restarting": wait for the server to come back, then reload the panel (new assets)
  useEffect(() => {
    if (job?.phase === 'restarting' && !restart) setRestart({ since: Date.now(), sawDown: false, from: s.current });
  }, [job?.phase, restart, s]);
  useEffect(() => {
    if (!restart) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const st = await get<any>('/api/auth/status');
        if (st.version !== restart.from || restart.sawDown) {
          toast(st.version !== restart.from ? `نسخهٔ ${st.version} اجرا شد؛ پنل دوباره بارگذاری می‌شود…` : 'سرور دوباره بالا آمد؛ پنل دوباره بارگذاری می‌شود…');
          setTimeout(() => window.location.reload(), 1200);
          return;
        }
      } catch {
        setRestart((r) => (r && !r.sawDown ? { ...r, sawDown: true } : r));
      }
      setTimeout(tick, 1500);
    };
    const t = setTimeout(tick, 1500);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [restart, toast]);

  const check = async () => {
    setChecking(true);
    try {
      const r = await post('/api/admin/update/check');
      toast(r.newer ? `نسخهٔ جدید ${r.latest.version} موجود است` : 'شما آخرین نسخه را دارید');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setChecking(false);
      reload();
    }
  };

  const install = async () => {
    const v = s.latest.version;
    const ok = await confirm({
      title: `نصب نسخهٔ ${v}`,
      message: `فایل نسخهٔ ${v} دانلود و بررسی می‌شود، از دیتابیس و فایل‌های فعلی پشتیبان گرفته می‌شود، فایل‌های برنامه جایگزین و سپس برنامه دوباره راه‌اندازی می‌شود. درخواست‌های در جریان چند ثانیه قطع می‌شوند. پوشهٔ data و فایل تنظیمات env دست نمی‌خورند.`,
      confirmText: 'نصب کن'
    });
    if (!ok) return;
    setBusy(true);
    try {
      await post('/api/admin/update/install', { version: v, force: force || undefined });
      setFast(true);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
      reload();
    }
  };

  const doUpload = async () => {
    if (!file) return;
    if (!(await confirm({ title: 'نصب از فایل ZIP', message: `فایل «${file.name}» بررسی و در صورت معتبر بودن نصب می‌شود (با پشتیبان‌گیری خودکار و راه‌اندازی مجدد).`, confirmText: 'بارگذاری و نصب' }))) return;
    setBusy(true);
    setUpPct(0);
    try {
      await uploadZip(file, force, setUpPct);
      setFast(true);
      setFile(null);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
      setUpPct(null);
      reload();
    }
  };

  const rollback = async (b: any) => {
    const ok = await confirm({
      title: `بازگشت به نسخهٔ ${b.fromVersion}`,
      message: `فایل‌های برنامه به نسخهٔ ${b.fromVersion} (پشتیبان ${dateTime(b.createdAt)}) برمی‌گردند و برنامه دوباره راه‌اندازی می‌شود. دیتابیس فعلی حفظ می‌شود. پیش از بازگشت از نسخهٔ فعلی هم پشتیبان گرفته می‌شود.`,
      confirmText: 'بازگرد',
      danger: true
    });
    if (!ok) return;
    setBusy(true);
    try {
      await post('/api/admin/update/rollback', { backupId: b.id });
      setFast(true);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
      reload();
    }
  };

  if (!s) return <Card title="به‌روزرسانی" className="lg:col-span-2">{error ? <div className="text-sm text-bad">{error}</div> : <div className="py-6 text-center text-sm text-muted">در حال بارگذاری…</div>}</Card>;

  const pct = job?.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : null;
  const stepIdx = job ? STEPS.indexOf(job.phase) : -1;
  const canAct = !s.reason && !active && !busy;

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          به‌روزرسانی
          {s.newer && <Badge tone="accent">نسخهٔ جدید</Badge>}
        </span>
      }
      className="lg:col-span-2"
      action={
        <Button size="sm" icon="refresh" loading={checking} disabled={active} onClick={check}>
          بررسی به‌روزرسانی
        </Button>
      }
    >
      <div className="space-y-4">
        {s.lastResult && (
          <div className={cx('flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm', s.lastResult.ok && !s.lastResult.rolledBack ? 'border-ok/30 bg-ok/10 text-ok' : 'border-warn/30 bg-warn/10 text-warn')}>
            <span className="flex items-start gap-2">
              <Icon name={s.lastResult.ok && !s.lastResult.rolledBack ? 'check' : 'alert'} className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {s.lastResult.message}
                <span className="block text-[11px] opacity-80">{dateTime(s.lastResult.at)}</span>
              </span>
            </span>
            <button className="text-xs opacity-70 hover:opacity-100" onClick={async () => { await post('/api/admin/update/dismiss'); reload(); }}>بستن</button>
          </div>
        )}

        {s.reason && <div className="rounded-xl border border-warn/30 bg-warn/10 px-4 py-2.5 text-xs leading-6 text-warn">{s.reason}</div>}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Info label="نسخهٔ فعلی" value={<span className="ltr">v{s.current}</span>} />
          <Info label="آخرین نسخهٔ منتشرشده" value={s.latest ? <span className="ltr">v{s.latest.version}</span> : '—'} />
          <Info label="آخرین بررسی" value={s.check.checkedAt ? ago(s.check.checkedAt) : 'هنوز بررسی نشده'} />
          <Info label="بررسی خودکار" value={s.config.autoCheck ? `هر ${s.config.checkIntervalHours} ساعت` : 'خاموش'} />
        </div>

        {s.check.error && (
          <div className="flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/10 px-4 py-2.5 text-xs leading-6 text-bad">
            <Icon name="alert" className="mt-1 h-4 w-4 shrink-0" />
            <span>{s.check.error}</span>
          </div>
        )}

        {job && (
          <div className={cx('rounded-xl border p-4', job.phase === 'failed' ? 'border-bad/30 bg-bad/5' : 'border-accent/30 bg-accent/5')} aria-live="polite">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="flex items-center gap-2 font-semibold">
                {job.phase !== 'failed' && job.phase !== 'restarting' && <Icon name="sync" className="h-4 w-4 animate-spin" />}
                {job.kind === 'rollback' ? 'بازگشت نسخه' : 'نصب به‌روزرسانی'}
                {job.version && <span className="ltr text-muted">v{job.version}</span>}
              </span>
              <Badge tone={job.phase === 'failed' ? 'bad' : job.phase === 'restarting' ? 'ok' : 'accent'}>{PHASES[job.phase] ?? job.phase}</Badge>
            </div>
            {job.phase !== 'failed' && (
              <ol className="mb-3 grid grid-cols-5 gap-1">
                {STEPS.map((st, i) => (
                  <li key={st} className="min-w-0">
                    <div className={cx('h-1.5 rounded-full', i < stepIdx ? 'bg-ok' : i === stepIdx ? 'bg-accent' : 'bg-line')} />
                    <div className={cx('mt-1 truncate text-[10px]', i === stepIdx ? 'text-fg' : 'text-muted')}>{PHASES[st]}</div>
                  </li>
                ))}
              </ol>
            )}
            {job.phase === 'downloading' && pct !== null && (
              <div className="mb-2 text-xs text-muted">
                <div className="mb-1 h-2 overflow-hidden rounded-full bg-line"><div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} /></div>
                <span className="ltr">{bytes(job.received)} / {bytes(job.total)} ({pct}%)</span>
              </div>
            )}
            <div className="text-xs leading-6 text-muted">{job.message}</div>
            {job.error && <div className="mt-2 text-xs leading-6 text-bad">{job.error}</div>}
            {job.phase === 'restarting' && (
              <div className="mt-2 text-xs leading-6 text-muted">
                {restart && Date.now() - restart.since > 90_000 ? 'سرور هنوز بالا نیامده است. اگر هاست شما Auto-restart ندارد، از پنل هاست دکمهٔ Start را بزنید.' : 'منتظر بالا آمدن نسخهٔ جدید… پنل خودکار دوباره بارگذاری می‌شود.'}
              </div>
            )}
          </div>
        )}

        {s.latest && (
          <div className="rounded-xl border border-line p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="ltr truncate text-right text-sm font-semibold">{s.latest.name}</div>
                <div className="text-[11px] text-muted">{s.latest.publishedAt ? `انتشار: ${dateTime(Date.parse(s.latest.publishedAt))}` : ''}</div>
              </div>
              {s.newer ? <Badge tone="accent">جدیدتر از نسخهٔ شما</Badge> : <Badge tone="ok">شما آخرین نسخه را دارید</Badge>}
            </div>
            {s.latest.notes && <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-panel2 p-3 font-sans text-xs leading-6 text-muted">{s.latest.notes}</pre>}
            {!s.installable && <div className="mt-2 text-xs text-warn">فایل ArshiaRouter-v{s.latest.version}.zip در این ریلیز پیدا نشد.</div>}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {(s.newer || force) && (
                <Button variant="primary" icon="download" loading={busy && !file} disabled={!canAct || !s.installable} onClick={install}>
                  {s.newer ? `نصب نسخهٔ ${s.latest.version}` : `نصب دوبارهٔ ${s.latest.version}`}
                </Button>
              )}
              <a className="text-xs text-accent hover:underline" href={s.latest.htmlUrl} target="_blank" rel="noreferrer noopener">مشاهدهٔ ریلیز در GitHub</a>
            </div>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <UpdateSource config={s.config} onSaved={reload} />
          <div className="space-y-3 rounded-xl border border-line p-4">
            <div className="text-sm font-semibold">نصب از فایل ZIP (روش جایگزین)</div>
            <p className="text-xs leading-6 text-muted">اگر سرور به GitHub دسترسی ندارد، فایل <span className="ltr">ArshiaRouter-vX.Y.Z.zip</span> را از صفحهٔ Releases دانلود و اینجا بارگذاری کنید (حداکثر {s.maxUploadMb}MB). همان بررسی‌ها و پشتیبان‌گیری انجام می‌شود.</p>
            <input ref={fileRef} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="flex flex-wrap items-center gap-2">
              <Button icon="upload" disabled={!canAct} onClick={() => fileRef.current?.click()}>انتخاب فایل ZIP</Button>
              {file && <span className="ltr min-w-0 truncate text-xs text-muted">{file.name} · {bytes(file.size)}</span>}
            </div>
            {upPct !== null && <div className="h-2 overflow-hidden rounded-full bg-line"><div className="h-full bg-accent transition-all" style={{ width: `${Math.round(upPct * 100)}%` }} /></div>}
            {file && <Button variant="primary" size="sm" loading={busy} disabled={!canAct} onClick={doUpload}>بارگذاری و نصب</Button>}
            <label className="flex items-start gap-2 text-xs leading-5 text-muted">
              <input type="checkbox" className="mt-1" checked={force} onChange={(e) => setForce(e.target.checked)} />
              <span>اجازهٔ نصب دوبارهٔ همین نسخه یا نسخهٔ قدیمی‌تر (فقط اگر می‌دانید چه می‌کنید)</span>
            </label>
          </div>
        </div>

        <div className="rounded-xl border border-line p-4">
          <div className="mb-1 text-sm font-semibold">راه‌اندازی مجدد</div>
          <p className="text-xs leading-6 text-muted">{s.runtime.restartHint}</p>
        </div>

        <div className="rounded-xl border border-line p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">پشتیبان‌های به‌روزرسانی و بازگشت</span>
            <span className="text-[11px] text-muted">۳ مورد آخر نگه داشته می‌شود · data/backups</span>
          </div>
          {s.backups.length === 0 ? (
            <div className="text-xs text-muted">هنوز پشتیبانی ساخته نشده است؛ پیش از هر به‌روزرسانی خودکار ساخته می‌شود.</div>
          ) : (
            <ul className="space-y-2">
              {s.backups.map((b: any) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-panel2 px-3 py-2 text-xs">
                  <span className="min-w-0">
                    <span className="font-medium">نسخهٔ <span className="ltr">{b.fromVersion}</span></span>
                    <span className="text-muted"> · {b.reason === 'rollback' ? 'پیش از بازگشت' : `پیش از نصب ${b.toVersion}`} · {dateTime(b.createdAt)} · {bytes(b.bytes)}{b.hasDb ? ' · شامل دیتابیس' : ''}</span>
                  </span>
                  {b.canRollback && b.fromVersion !== s.current && (
                    <Button size="sm" variant="danger" disabled={!canAct} onClick={() => rollback(b)}>بازگشت به {b.fromVersion}</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] leading-5 text-muted">بازگشت فقط فایل‌های برنامه را برمی‌گرداند و دیتابیس فعلی حفظ می‌شود. اگر برنامه اصلاً اجرا نمی‌شود: <span className="ltr inline-block whitespace-nowrap font-mono">node index.js --rollback</span></p>
        </div>
      </div>
    </Card>
  );
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg bg-panel2 px-3 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="mt-0.5 text-sm font-semibold">{value}</div>
    </div>
  );
}

function UpdateSource({ config, onSaved }: { config: any; onSaved: () => void }) {
  const toast = useToast();
  const [repo, setRepo] = useState(config.repo);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setRepo(config.repo), [config.repo]);
  const save = async (patch: Record<string, unknown>, msg: string) => {
    setBusy(true);
    try {
      await put('/api/admin/update/config', patch);
      toast(msg);
      setToken('');
      onSaved();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const repoEnv = config.repoSource === 'env';
  const tokenEnv = config.tokenSource === 'env';
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <div className="text-sm font-semibold">منبع به‌روزرسانی (GitHub Releases)</div>
      <Field label="مخزن (owner/repo)" hint={repoEnv ? 'از متغیر محیطی UPDATE_REPO خوانده می‌شود' : undefined}>
        <Input className="ltr" value={repo} disabled={repoEnv} onChange={(e) => setRepo(e.target.value)} placeholder="arshia8058/ArshiaRouter" />
      </Field>
      <Field
        label="توکن GitHub (اختیاری)"
        hint={tokenEnv ? 'از متغیر محیطی UPDATE_GITHUB_TOKEN خوانده می‌شود' : config.tokenSet ? `ذخیره شده (${config.tokenHint ?? '…'}) — به‌صورت رمزنگاری‌شده؛ هرگز نمایش داده نمی‌شود. برای تغییر، توکن جدید را وارد کنید.` : 'لازم نیست — مخزن عمومی است و بدون توکن کار می‌کند (سقف GitHub بدون توکن: ۶۰ درخواست در ساعت برای هر IP). فقط برای فورک خصوصی یا سقف درخواست بیشتر: توکن Fine-grained فقط‌خواندنی (Contents: Read-only). راهنما در README.'}
      >
        <Input className="ltr" type="password" autoComplete="off" disabled={tokenEnv} value={token} onChange={(e) => setToken(e.target.value)} placeholder={config.tokenSet ? '••••••••' : 'اختیاری — github_pat_…'} />
      </Field>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
        <div>
          <div className="text-sm">بررسی خودکار</div>
          <div className="text-[11px] text-muted">هر {config.checkIntervalHours} ساعت؛ فقط اعلان می‌دهد و بدون تأیید شما چیزی نصب نمی‌شود.</div>
        </div>
        <Toggle checked={config.autoCheck} onChange={(v) => save({ autoCheck: v }, v ? 'بررسی خودکار روشن شد' : 'بررسی خودکار خاموش شد')} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={(repoEnv || repo === config.repo) && (tokenEnv || !token)}
          onClick={() => save({ ...(repoEnv || repo === config.repo ? {} : { repo }), ...(token && !tokenEnv ? { token } : {}) }, 'تنظیمات به‌روزرسانی ذخیره شد')}
        >
          ذخیره
        </Button>
        {config.tokenSource === 'saved' && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ token: '' }, 'توکن حذف شد')}>
            حذف توکن
          </Button>
        )}
      </div>
    </div>
  );
}
