import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/hooks';
import { api, post, put } from '../lib/api';
import { ago, bytes, dateTime, duration, fa } from '../lib/format';
import { Badge, Button, Card, ErrorBanner, Field, HeaderExtra, Input, Loading, Modal, NumberInput, PageHeader, Select, Tabs, Textarea, Toggle, useConfirm, useToast } from '../components/ui';
import { RouterPage } from './Router';
import { UpdatePanel } from './UpdatePanel';

type SettingsTab = 'general' | 'router' | 'security' | 'system';

export function SettingsPage({ onChanged, initialTab }: { onChanged: () => void; initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'general');
  useEffect(() => {
    const on = () => window.location.hash.includes('tab=update') && setTab('system');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const tabs = (
    <Tabs
      value={tab}
      onChange={setTab}
      items={[
        { value: 'general', label: 'عمومی و دسترسی' },
        { value: 'router', label: 'Router و Routing' },
        { value: 'security', label: 'امنیت' },
        { value: 'system', label: 'سیستم و به‌روزرسانی' }
      ]}
    />
  );
  return (
    <HeaderExtra.Provider value={tabs}>
      {tab === 'router' ? (
        <RouterPage />
      ) : (
        <>
          <PageHeader eyebrow="Settings" title="تنظیمات" desc="تنظیمات عمومی و دسترسی، Router، امنیت، به‌روزرسانی، نگهداری گزارش‌ها و پشتیبان‌گیری." />
          {tab === 'general' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <GeneralSettings onChanged={onChanged} />
            </div>
          )}
          {tab === 'security' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <SecuritySettings />
            </div>
          )}
          {tab === 'system' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <UpdatePanel />
              <SystemInfo />
              <BackupRestore />
            </div>
          )}
        </>
      )}
    </HeaderExtra.Provider>
  );
}

function GeneralSettings({ onChanged }: { onChanged: () => void }) {
  const { data, error, loading, reload } = useApi<any>('/api/admin/settings');
  const toast = useToast();
  const [f, setF] = useState<any>(null);
  const [cors, setCors] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) {
      setF(data);
      setCors((data.corsOrigins ?? []).join('\n'));
    }
  }, [data]);
  if (loading || !f) return <Card title="تنظیمات عمومی"><Loading /></Card>;
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      await put('/api/admin/settings', { ...f, corsOrigins: cors.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) });
      toast('تنظیمات ذخیره شد');
      reload();
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="تنظیمات عمومی" action={<Button size="sm" variant="primary" loading={busy} onClick={save}>ذخیره</Button>}>
      <ErrorBanner error={error} />
      <div className="space-y-4">
        <Field label="نام نمونه" hint="در عنوان پنل نمایش داده می‌شود"><Input value={f.instanceName} onChange={(e) => set('instanceName', e.target.value)} /></Field>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
          <div><div className="text-sm">الزام کلید API برای /v1</div><div className="text-[11px] text-muted">اگر خاموش باشد هر کسی به آدرس سرور دسترسی دارد می‌تواند از Router استفاده کند.</div></div>
          <Toggle checked={f.requireApiKey} onChange={(v) => set('requireApiKey', v)} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
          <div><div className="text-sm">اجازهٔ آدرس‌های محلی/خصوصی برای Providerها</div><div className="text-[11px] text-muted">برای Ollama/LM Studio روی همین سرور لازم است. در غیر این صورت خاموش بماند (محافظت SSRF).</div></div>
          <Toggle checked={f.allowPrivateProviderUrls} onChange={(v) => set('allowPrivateProviderUrls', v)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="نگهداری تاریخچه (روز)" hint="درخواست‌ها، اجرای Comboها و تست مدل‌ها؛ هر ساعت و هنگام تغییر پاک‌سازی می‌شود"><NumberInput value={f.logRetentionDays} onChange={(v) => set('logRetentionDays', v ?? 30)} min={1} /></Field>
          <Field label="نگهداری گزارش‌های سیستم (روز)"><NumberInput value={f.eventRetentionDays} onChange={(v) => set('eventRetentionDays', v ?? 30)} min={1} /></Field>
          <Field label="مدت اعتبار نشست مدیر (ساعت)"><NumberInput value={f.sessionTtlHours} onChange={(v) => set('sessionTtlHours', v ?? 168)} min={1} /></Field>
          <Field label="محدودیت درخواست پنل در دقیقه (هر IP)"><NumberInput value={f.adminRateLimitPerMin} onChange={(v) => set('adminRateLimitPerMin', v ?? 600)} min={30} /></Field>
          <Field label="محدودیت /v1 در دقیقه (هر IP)" hint="۰ = غیرفعال"><NumberInput value={f.gatewayRateLimitPerMinPerIp} onChange={(v) => set('gatewayRateLimitPerMinPerIp', v ?? 0)} min={0} /></Field>
          <Field label="حداکثر حجم درخواست (MB)" hint="پس از راه‌اندازی مجدد اعمال می‌شود"><NumberInput value={f.maxRequestBodyMb} onChange={(v) => set('maxRequestBodyMb', v ?? 25)} min={1} max={100} /></Field>
        </div>
        <Field label="Originهای مجاز CORS برای /v1" hint="هر خط یک origin مثل https://app.example.com — خالی = بدون CORS (امن‌ترین). * یعنی همه.">
          <Textarea className="ltr font-mono text-xs" value={cors} onChange={(e) => setCors(e.target.value)} />
        </Field>
      </div>
    </Card>
  );
}

function SecuritySettings() {
  const toast = useToast();
  const me = useApi<any>('/api/auth/me');
  const sessions = useApi<any>('/api/auth/sessions');
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async () => {
    if (next !== next2) return toast('تکرار رمز یکسان نیست', 'bad');
    setBusy(true);
    try {
      await post('/api/auth/password', { currentPassword: cur, newPassword: next });
      toast('رمز عبور تغییر کرد؛ نشست‌های دیگر بسته شدند');
      setCur('');
      setNext('');
      setNext2('');
      sessions.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="امنیت حساب">
      <div className="space-y-4">
        {me.data && <div className="text-xs text-muted">کاربر: <b className="ltr text-fg">{me.data.username}</b> · آخرین تغییر رمز: {dateTime(me.data.passwordChangedAt)}</div>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="رمز فعلی"><Input className="ltr" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="رمز جدید"><Input className="ltr" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <Field label="تکرار رمز جدید"><Input className="ltr" type="password" autoComplete="new-password" value={next2} onChange={(e) => setNext2(e.target.value)} /></Field>
        </div>
        <Button variant="primary" size="sm" loading={busy} disabled={!cur || !next} onClick={change}>تغییر رمز عبور</Button>
        <div className="border-t border-line pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-muted">نشست‌های فعال</span>
            <Button size="sm" variant="ghost" onClick={async () => { await post('/api/auth/sessions/revoke-others'); toast('سایر نشست‌ها بسته شدند'); sessions.reload(); }}>بستن سایر نشست‌ها</Button>
          </div>
          <ul className="space-y-1.5">
            {sessions.data?.items?.map((s: any) => (
              <li key={s.id} className="flex items-center justify-between gap-2 rounded-lg bg-panel2 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 overflow-hidden">
                  <span className="ltr block truncate" title={s.userAgent}>{s.userAgent || 'نامشخص'}</span>
                  <span className="ltr text-muted">{s.ip}</span>
                </span>
                <span className="shrink-0 text-muted">{s.id === sessions.data.current ? <Badge tone="ok">همین دستگاه</Badge> : ago(s.lastSeenAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  );
}

function SystemInfo() {
  const { data, reload } = useApi<any>('/api/admin/system', { interval: 15_000 });
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Card title="اطلاعات سیستم" action={<Button size="sm" variant="ghost" loading={busy} onClick={async () => { setBusy(true); try { const r = await post('/api/admin/maintenance/prune'); toast(`پاک‌سازی: ${fa(r.requests)} درخواست، ${fa(r.comboRuns)} اجرای Combo، ${fa(r.modelTests)} تست و ${fa(r.events)} رخداد قدیمی`); reload(); } finally { setBusy(false); } }}>پاک‌سازی داده‌های قدیمی</Button>}>
      {!data ? <Loading /> : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          {[
            ['نسخه', data.version],
            ['Node.js', data.node],
            ['سیستم', data.platform],
            ['مدت اجرا', duration(data.uptimeSec)],
            ['حافظهٔ مصرفی (RSS)', bytes(data.memory.rss)],
            ['Heap', `${bytes(data.memory.heapUsed)} / ${bytes(data.memory.heapTotal)}`],
            ['حجم دیتابیس', bytes(data.dbSize)],
            ['نسخهٔ Schema', fa(data.schemaVersion)],
            ['رکورد درخواست', fa(data.counts.requests)],
            ['رکورد رخداد', fa(data.counts.events)],
            ['درخواست جاری', fa(data.inflight)],
            ['پورت', data.port ? `${data.port} (${data.portSource})` : 'سوکت هاست'],
            ['منبع کلید رمزنگاری', data.encryptionKeySource === 'env' ? 'متغیر محیطی' : 'فایل secret.key']
          ].map(([k, v]) => (
            <div key={k as string}><dt className="text-muted">{k}</dt><dd className="ltr text-right font-medium">{v}</dd></div>
          ))}
          {data.publicUrl && <div className="col-span-2"><dt className="text-muted">آدرس عمومی پنل</dt><dd className="ltr break-all text-left font-mono">{data.publicUrl}</dd></div>}
          {data.apiBaseUrl && <div className="col-span-2"><dt className="text-muted">Base URL برای کلاینت‌ها</dt><dd className="ltr break-all text-left font-mono">{data.apiBaseUrl}</dd></div>}
          <div className="col-span-2"><dt className="text-muted">پوشهٔ داده</dt><dd className="ltr break-all text-left font-mono">{data.dataDir}</dd></div>
        </dl>
      )}
    </Card>
  );
}

function BackupRestore() {
  const toast = useToast();
  const confirm = useConfirm();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<any>(null);
  const [fileName, setFileName] = useState('');
  const [rpass, setRpass] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [includeSettings, setIncludeSettings] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setBusy(true);
    try {
      const data = await post('/api/admin/backup/export', pass ? { passphrase: pass } : {});
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `arshiarouter-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast(pass ? 'پشتیبان همراه با کلیدهای رمزنگاری‌شده دانلود شد' : 'پشتیبان (بدون کلیدهای Provider) دانلود شد');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const loadFile = async (f: File) => {
    try {
      const text = await f.text();
      setFile(JSON.parse(text));
      setFileName(f.name);
      setPreview(null);
    } catch {
      toast('فایل JSON معتبر نیست', 'bad');
    }
  };

  const doPreview = async () => {
    setBusy(true);
    try {
      setPreview(await api('POST', '/api/admin/backup/preview', { backup: file, passphrase: rpass || undefined }));
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const doRestore = async () => {
    if (mode === 'replace' && !(await confirm({ title: 'جایگزینی کامل', message: 'همهٔ Providerها، کلیدها، مدل‌ها، Aliasها و کلیدهای API فعلی حذف و با محتوای فایل جایگزین می‌شوند.', confirmText: 'جایگزین کن', danger: true }))) return;
    setBusy(true);
    try {
      const r = await api('POST', '/api/admin/backup/restore', { backup: file, passphrase: rpass || undefined, mode, includeSettings });
      toast(`بازیابی شد: ${fa(r.providers)} Provider، ${fa(r.keys)} کلید، ${fa(r.models)} مدل، ${fa(r.aliases)} Alias، ${fa(r.apiKeys)} کلید API${r.keysSkipped ? ` (${fa(r.keysSkipped)} کلید بدون رمز رد شد)` : ''}`);
      setPreview(null);
      setFile(null);
      setFileName('');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="پشتیبان‌گیری و بازیابی" className="lg:col-span-2">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="text-sm font-semibold">دریافت پشتیبان</div>
          <p className="text-xs leading-6 text-muted">شامل Providerها، مدل‌ها، Aliasها، کلیدهای API (به‌صورت hash) و تنظیمات. کلیدهای Provider فقط در صورت تعیین رمز، رمزنگاری‌شده با همان رمز در فایل قرار می‌گیرند. تاریخچهٔ درخواست‌ها در پشتیبان نیست.</p>
          <Field label="رمز فایل پشتیبان (اختیاری، حداقل ۸ نویسه)"><Input className="ltr" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
          <Button variant="primary" icon="download" loading={busy} onClick={doExport} disabled={!!pass && pass.length < 8}>دانلود فایل پشتیبان</Button>
        </div>
        <div className="space-y-3">
          <div className="text-sm font-semibold">بازیابی</div>
          <input ref={inputRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])} />
          <div className="flex flex-wrap items-center gap-2">
            <Button icon="upload" onClick={() => inputRef.current?.click()}>انتخاب فایل</Button>
            {fileName && <span className="ltr text-xs text-muted">{fileName}</span>}
          </div>
          {file && (
            <>
              <Field label="رمز فایل (اگر هنگام دریافت تعیین شده)"><Input className="ltr" type="password" value={rpass} onChange={(e) => setRpass(e.target.value)} /></Field>
              <Button size="sm" loading={busy} onClick={doPreview}>پیش‌نمایش</Button>
            </>
          )}
        </div>
      </div>
      {preview && (
        <Modal open onClose={() => setPreview(null)} title="پیش‌نمایش بازیابی" footer={preview.valid ? <><Button variant="primary" loading={busy} onClick={doRestore}>بازیابی</Button><Button variant="ghost" onClick={() => setPreview(null)}>انصراف</Button></> : <Button onClick={() => setPreview(null)}>بستن</Button>}>
          {!preview.valid ? (
            <div className="rounded-lg border border-bad/30 bg-bad/10 p-3 text-xs text-bad">{preview.error}</div>
          ) : (
            <div className="space-y-3 text-sm">
              <div className="text-xs text-muted">تاریخ فایل: {dateTime(preview.createdAt)}</div>
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                {[['Provider', preview.counts.providers], ['کلید Provider', preview.counts.keys], ['مدل', preview.counts.models], ['Alias', preview.counts.aliases], ['کلید API', preview.counts.apiKeys]].map(([k, v]) => (
                  <div key={k as string} className="rounded-lg bg-panel2 p-2"><div className="num text-lg font-bold">{fa(v as number)}</div><div className="text-muted">{k}</div></div>
                ))}
              </div>
              {preview.hasSecrets ? (
                <Badge tone={preview.secretsUnlocked ? 'ok' : 'warn'}>{preview.secretsUnlocked ? 'کلیدهای Provider قابل بازیابی هستند' : 'رمز وارد نشده؛ کلیدهای Provider بازیابی نمی‌شوند'}</Badge>
              ) : (
                <Badge tone="warn">فایل بدون کلیدهای Provider است</Badge>
              )}
              {(preview.conflicts.providers.length > 0 || preview.conflicts.aliases.length > 0 || preview.conflicts.apiKeys > 0) && (
                <div className="rounded-lg border border-warn/30 bg-warn/10 p-3 text-xs text-warn">
                  موارد تکراری (در حالت ادغام نادیده گرفته می‌شوند): {[...preview.conflicts.providers, ...preview.conflicts.aliases].join('، ')} {preview.conflicts.apiKeys ? `· ${fa(preview.conflicts.apiKeys)} کلید API` : ''}
                </div>
              )}
              <Field label="حالت بازیابی">
                <Select value={mode} onChange={(e) => setMode(e.target.value as any)}>
                  <option value="merge">ادغام (موارد موجود حفظ می‌شوند)</option>
                  <option value="replace">جایگزینی کامل</option>
                </Select>
              </Field>
              {mode === 'merge' && (
                <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={includeSettings} onChange={(e) => setIncludeSettings(e.target.checked)} /> تنظیمات Router و عمومی هم بازیابی شوند</label>
              )}
            </div>
          )}
        </Modal>
      )}
    </Card>
  );
}
