import { useState } from 'react';
import { useApi } from '../lib/hooks';
import { del, post, put } from '../lib/api';
import { ago, dateTime, fa, ms } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconButton, Input, Loading, Modal, NumberInput, PageHeader, Select, StatusDot, Toggle, useConfirm, useToast, cx } from '../components/ui';
import { STATUS_LABEL } from './Dashboard';

interface KeyView {
  id: number;
  label: string;
  keyHint: string;
  enabled: boolean;
  priority: number;
  weight: number;
  rpmLimit: number;
  lastError: string | null;
  lastErrorAt: number | null;
  lastUsedAt: number | null;
  successCount: number;
  failureCount: number;
  circuit: { state: string; failures: number; openUntil: number | null };
  cooldownUntil: number | null;
  latencyMs: number | null;
  rpmUsed: number;
}

interface ProviderView {
  id: number;
  name: string;
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  weight: number;
  rpmLimit: number;
  timeoutMs: number;
  headerNames: string[];
  options: { streamUsage?: boolean; anthropicVersion?: string; note?: string };
  keys: KeyView[];
  modelCount: number;
  status: string;
  keylessCircuit: { state: string } | null;
  lastProbe: { ok: boolean; error: string | null; at: number; latencyMs: number } | null;
  rpmUsed: number;
}

const CIRCUIT_LABEL: Record<string, { label: string; tone: 'ok' | 'bad' | 'warn' }> = {
  closed: { label: 'سالم', tone: 'ok' },
  open: { label: 'Circuit باز', tone: 'bad' },
  half_open: { label: 'نیمه‌باز (آزمایشی)', tone: 'warn' }
};

export function ProvidersPage() {
  const { data, error, loading, reload } = useApi<ProviderView[]>('/api/admin/providers', { interval: 15_000 });
  const meta = useApi<any>('/api/admin/adapters');
  const [editing, setEditing] = useState<ProviderView | 'new' | null>(null);
  const [keyModal, setKeyModal] = useState<{ provider: ProviderView; key?: KeyView } | null>(null);
  const [errorsFor, setErrorsFor] = useState<ProviderView | null>(null);

  return (
    <>
      <PageHeader
        eyebrow="Upstream providers"
        title="Providerها"
        desc="سرویس‌های هوش مصنوعی متصل، کلیدهای API هرکدام، وضعیت اتصال و اولویت مسیریابی."
        actions={
          <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
            افزودن Provider
          </Button>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : data && data.length === 0 ? (
        <Card>
          <EmptyState icon="providers" title="Providerی ثبت نشده است" desc="OpenAI، OpenRouter، Groq، DeepSeek، Ollama یا هر سرویس سازگار با OpenAI را اضافه کنید." action={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>افزودن Provider</Button>} />
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {data?.map((p) => (
            <ProviderCard key={p.id} p={p} adapters={meta.data?.adapters ?? []} reload={reload} onEdit={() => setEditing(p)} onAddKey={() => setKeyModal({ provider: p })} onEditKey={(k) => setKeyModal({ provider: p, key: k })} onErrors={() => setErrorsFor(p)} />
          ))}
        </div>
      )}
      {editing && <ProviderModal provider={editing === 'new' ? null : editing} meta={meta.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {keyModal && <KeyModal provider={keyModal.provider} keyItem={keyModal.key} onClose={() => setKeyModal(null)} onSaved={() => { setKeyModal(null); reload(); }} />}
      {errorsFor && <ErrorsModal provider={errorsFor} onClose={() => setErrorsFor(null)} />}
    </>
  );
}

function ProviderCard({ p, adapters, reload, onEdit, onAddKey, onEditKey, onErrors }: { p: ProviderView; adapters: any[]; reload: () => void; onEdit: () => void; onAddKey: () => void; onEditKey: (k: KeyView) => void; onErrors: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const s = STATUS_LABEL[p.status] ?? STATUS_LABEL.healthy;
  const adapter = adapters.find((a) => a.id === p.adapter);

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card animate-fadeIn overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusDot tone={s.tone === 'default' ? 'muted' : s.tone} />
            <h2 className="ltr truncate font-semibold">{p.name}</h2>
            <Badge tone={s.tone}>{s.label}</Badge>
            <Badge tone="blue">{adapter?.label ?? p.adapter}</Badge>
          </div>
          <div className="ltr mt-1 truncate text-xs text-muted" title={p.baseUrl}>{p.baseUrl}</div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
            <span>اولویت: <b className="num text-fg">{fa(p.priority)}</b></span>
            <span>وزن: <b className="num text-fg">{fa(p.weight)}</b></span>
            <span>RPM: <b className="num text-fg">{p.rpmLimit ? `${fa(p.rpmUsed)} / ${fa(p.rpmLimit)}` : 'نامحدود'}</b></span>
            <span>مدل‌ها: <b className="num text-fg">{fa(p.modelCount)}</b></span>
            {p.timeoutMs > 0 && <span>Timeout: <b className="num text-fg">{ms(p.timeoutMs)}</b></span>}
          </div>
          {p.lastProbe && (
            <div className={cx('mt-1 text-[11px]', p.lastProbe.ok ? 'text-ok' : 'text-bad')}>
              آخرین بررسی: {p.lastProbe.ok ? `موفق (${ms(p.lastProbe.latencyMs)})` : p.lastProbe.error} · {ago(p.lastProbe.at)}
            </div>
          )}
        </div>
        <Toggle
          checked={p.enabled}
          label="فعال/غیرفعال"
          onChange={(v) => run('toggle', async () => { await put(`/api/admin/providers/${p.id}`, { enabled: v }); toast(v ? 'Provider فعال شد' : 'Provider غیرفعال شد'); reload(); })}
        />
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2.5">
        <Button size="sm" icon="bolt" loading={busy === 'test'} onClick={() => run('test', async () => {
          const r = await post(`/api/admin/providers/${p.id}/test`, {});
          const okCount = r.results.filter((x: any) => x.ok).length;
          toast(okCount === r.results.length ? `اتصال موفق (${fa(okCount)}/${fa(r.results.length)})` : `اتصال ناموفق: ${r.results.find((x: any) => !x.ok)?.error ?? ''}`, okCount === r.results.length ? 'ok' : 'bad');
          reload();
        })}>تست اتصال</Button>
        <Button size="sm" icon="sync" loading={busy === 'sync'} onClick={() => run('sync', async () => {
          const r = await post(`/api/admin/providers/${p.id}/sync-models`);
          toast(`${fa(r.added)} مدل جدید اضافه شد (از ${fa(r.total)})`);
          reload();
        })}>دریافت مدل‌ها</Button>
        <Button size="sm" icon="edit" onClick={onEdit}>ویرایش</Button>
        <Button size="sm" icon="alert" variant="ghost" onClick={onErrors}>خطاهای اخیر</Button>
        <Button size="sm" icon="refresh" variant="ghost" loading={busy === 'reset'} onClick={() => run('reset', async () => { await post(`/api/admin/providers/${p.id}/reset-circuit`); toast('وضعیت سلامت بازنشانی شد'); reload(); })}>بازنشانی سلامت</Button>
        <Button size="sm" icon="trash" variant="danger" className="mr-auto" onClick={async () => {
          if (await confirm({ title: `حذف ${p.name}`, message: 'این Provider همراه با همهٔ کلیدها و مدل‌هایش حذف می‌شود. Aliasهایی که به آن اشاره می‌کنند دیگر به این مقصد هدایت نمی‌شوند.', confirmText: 'حذف', danger: true })) {
            run('del', async () => { await del(`/api/admin/providers/${p.id}`); toast('Provider حذف شد'); reload(); });
          }
        }}>حذف</Button>
      </div>
      <div className="border-t border-line bg-panel2/40">
        <div className="flex items-center justify-between px-4 py-2">
          <span className="text-xs font-semibold text-muted">کلیدهای API ({fa(p.keys.length)})</span>
          <Button size="sm" variant="ghost" icon="plus" onClick={onAddKey}>افزودن کلید</Button>
        </div>
        {p.keys.length === 0 ? (
          <div className="px-4 pb-3 text-xs text-muted">{adapter?.requiresKey ? 'این Provider بدون کلید قابل استفاده نیست.' : 'بدون کلید (برای سرویس‌های محلی مانند Ollama مناسب است).'}</div>
        ) : (
          <ul className="divide-y divide-line/60">
            {p.keys.map((k) => {
              const c = k.cooldownUntil ? { label: 'در حال استراحت', tone: 'warn' as const } : CIRCUIT_LABEL[k.circuit.state] ?? CIRCUIT_LABEL.closed;
              return (
                <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{k.label}</span>
                      <code className="ltr rounded bg-panel px-1.5 py-0.5 text-[11px] text-muted">{k.keyHint}</code>
                      <Badge tone={k.enabled ? c.tone : 'default'}>{k.enabled ? c.label : 'غیرفعال'}</Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted">
                      <span>موفق {fa(k.successCount)} · ناموفق {fa(k.failureCount)}</span>
                      <span>تأخیر {ms(k.latencyMs)}</span>
                      <span>اولویت {fa(k.priority)} · وزن {fa(k.weight)}</span>
                      {k.rpmLimit > 0 && <span>RPM {fa(k.rpmUsed)}/{fa(k.rpmLimit)}</span>}
                      {k.lastUsedAt && <span>آخرین استفاده {ago(k.lastUsedAt)}</span>}
                      {k.cooldownUntil && <span className="text-warn">تا {dateTime(k.cooldownUntil)}</span>}
                    </div>
                    {k.lastError && <div className="ltr mt-1 truncate text-[11px] text-bad" title={k.lastError}>{k.lastError} {k.lastErrorAt ? `(${ago(k.lastErrorAt)})` : ''}</div>}
                  </div>
                  <div className="flex items-center gap-1">
                    <Toggle checked={k.enabled} label="فعال/غیرفعال کلید" onChange={(v) => run('k', async () => { await put(`/api/admin/keys/${k.id}`, { enabled: v }); reload(); })} />
                    <IconButton icon="bolt" label="تست کلید" onClick={() => run('k', async () => {
                      const r = await post(`/api/admin/providers/${p.id}/test`, { keyId: k.id });
                      const x = r.results[0];
                      toast(x.ok ? `کلید سالم است (${ms(x.latencyMs)})` : `خطا: ${x.error}`, x.ok ? 'ok' : 'bad');
                      reload();
                    })} />
                    <IconButton icon="refresh" label="بازنشانی خطا و Circuit" onClick={() => run('k', async () => { await post(`/api/admin/keys/${k.id}/reset`); toast('وضعیت کلید بازنشانی شد'); reload(); })} />
                    <IconButton icon="edit" label="ویرایش کلید" onClick={() => onEditKey(k)} />
                    <IconButton icon="trash" label="حذف کلید" className="hover:text-bad" onClick={async () => {
                      if (await confirm({ title: 'حذف کلید', message: `کلید «${k.label}» حذف شود؟`, confirmText: 'حذف', danger: true })) run('k', async () => { await del(`/api/admin/keys/${k.id}`); toast('کلید حذف شد'); reload(); });
                    }} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function ProviderModal({ provider, meta, onClose, onSaved }: { provider: ProviderView | null; meta: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const isNew = !provider;
  const [form, setForm] = useState({
    name: provider?.name ?? '',
    adapter: provider?.adapter ?? 'openai-compatible',
    baseUrl: provider?.baseUrl ?? '',
    priority: provider?.priority ?? 100,
    weight: provider?.weight ?? 1,
    rpmLimit: provider?.rpmLimit ?? 0,
    timeoutMs: provider?.timeoutMs ?? 0,
    enabled: provider?.enabled ?? true,
    streamUsage: provider?.options?.streamUsage ?? true,
    anthropicVersion: provider?.options?.anthropicVersion ?? '',
    apiKey: '',
    keyLabel: 'کلید اصلی'
  });
  const [headers, setHeaders] = useState<Array<{ k: string; v: string }>>(provider?.headerNames.map((k) => ({ k, v: '' })) ?? []);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const applyPreset = (id: string) => {
    const p = meta?.presets?.find((x: any) => x.id === id);
    if (!p) return;
    setForm((f) => ({ ...f, adapter: p.adapter, baseUrl: p.baseUrl, name: f.name || (id === 'custom' ? '' : id) }));
  };

  const headerObj = () => Object.fromEntries(headers.filter((h) => h.k.trim()).map((h) => [h.k.trim(), h.v]));

  const doTest = async () => {
    setTest(null);
    setBusy(true);
    try {
      const r = isNew || form.apiKey
        ? await post('/api/admin/providers/test-draft', { adapter: form.adapter, baseUrl: form.baseUrl, apiKey: form.apiKey || undefined, headers: headerObj() })
        : await post(`/api/admin/providers/${provider!.id}/test`, {}).then((x) => ({ ok: x.ok, error: x.results.find((y: any) => !y.ok)?.error, modelCount: x.results[0]?.modelCount, latencyMs: x.results[0]?.latencyMs }));
      setTest(r.ok ? { ok: true, text: `اتصال موفق · ${fa(r.modelCount)} مدل · ${ms(r.latencyMs)}` } : { ok: false, text: r.error ?? 'ناموفق' });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      const body: any = {
        name: form.name.trim(),
        adapter: form.adapter,
        baseUrl: form.baseUrl.trim(),
        priority: form.priority,
        weight: form.weight,
        rpmLimit: form.rpmLimit,
        timeoutMs: form.timeoutMs,
        enabled: form.enabled,
        headers: headerObj(),
        options: { streamUsage: form.streamUsage, ...(form.adapter === 'anthropic' && form.anthropicVersion ? { anthropicVersion: form.anthropicVersion } : {}) }
      };
      if (isNew) {
        if (form.apiKey) {
          body.apiKey = form.apiKey;
          body.keyLabel = form.keyLabel || 'کلید اصلی';
        }
        await post('/api/admin/providers', body);
        toast('Provider اضافه شد. حالا «دریافت مدل‌ها» را بزنید.');
      } else {
        await put(`/api/admin/providers/${provider!.id}`, body);
        toast('تغییرات ذخیره شد');
      }
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const adapter = meta?.adapters?.find((a: any) => a.id === form.adapter);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={isNew ? 'افزودن Provider' : `ویرایش ${provider!.name}`}
      footer={
        <>
          <Button variant="primary" loading={busy} onClick={save}>{isNew ? 'افزودن' : 'ذخیره'}</Button>
          <Button icon="bolt" loading={busy} onClick={doTest} disabled={!form.baseUrl}>تست اتصال</Button>
          <Button variant="ghost" onClick={onClose}>انصراف</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {isNew && (
          <Field label="الگوی آماده" className="sm:col-span-2" hint="فقط فرم را پر می‌کند؛ همه‌چیز قابل تغییر است.">
            <Select defaultValue="" onChange={(e) => applyPreset(e.target.value)}>
              <option value="" disabled>انتخاب سرویس…</option>
              {meta?.presets?.map((p: any) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </Select>
          </Field>
        )}
        <Field label="نام اختصاصی" hint="در نام مدل‌ها استفاده می‌شود؛ مثال: openai/gpt-4o">
          <Input className="ltr" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="openai" />
        </Field>
        <Field label="Adapter" hint={adapter?.description}>
          <Select value={form.adapter} onChange={(e) => set('adapter', e.target.value)}>
            {meta?.adapters?.map((a: any) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </Select>
        </Field>
        <Field label="Base URL" className="sm:col-span-2" hint="معمولاً به /v1 ختم می‌شود. آدرس‌های محلی فقط با فعال بودن «اجازهٔ آدرس محلی» در تنظیمات مجازند.">
          <Input className="ltr" value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="https://api.openai.com/v1" />
        </Field>
        {isNew && (
          <>
            <Field label="API Key (اختیاری)" hint="رمزنگاری‌شده ذخیره می‌شود و دیگر نمایش داده نمی‌شود.">
              <Input className="ltr" type="password" autoComplete="off" value={form.apiKey} onChange={(e) => set('apiKey', e.target.value)} />
            </Field>
            <Field label="نام کلید">
              <Input value={form.keyLabel} onChange={(e) => set('keyLabel', e.target.value)} />
            </Field>
          </>
        )}
        <Field label="اولویت" hint="عدد کمتر = اولویت بالاتر">
          <NumberInput value={form.priority} onChange={(v) => set('priority', v ?? 100)} min={0} />
        </Field>
        <Field label="وزن" hint="برای استراتژی Weighted">
          <NumberInput value={form.weight} onChange={(v) => set('weight', v ?? 1)} min={1} />
        </Field>
        <Field label="محدودیت درخواست در دقیقه" hint="۰ = نامحدود">
          <NumberInput value={form.rpmLimit} onChange={(v) => set('rpmLimit', v ?? 0)} min={0} />
        </Field>
        <Field label="Timeout اختصاصی (ms)" hint="۰ = استفاده از تنظیم سراسری">
          <NumberInput value={form.timeoutMs} onChange={(v) => set('timeoutMs', v ?? 0)} min={0} />
        </Field>
        <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm">فعال</span>
          <Toggle checked={form.enabled} onChange={(v) => set('enabled', v)} />
        </div>
        <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm">درخواست usage در Stream</span>
          <Toggle checked={form.streamUsage} onChange={(v) => set('streamUsage', v)} />
        </div>
        {form.adapter === 'anthropic' && (
          <Field label="anthropic-version" hint="پیش‌فرض 2023-06-01">
            <Input className="ltr" value={form.anthropicVersion} onChange={(e) => set('anthropicVersion', e.target.value)} placeholder="2023-06-01" />
          </Field>
        )}
        <div className="sm:col-span-2">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="label mb-0">هدرهای اختصاصی (رمزنگاری‌شده)</span>
            <Button size="sm" variant="ghost" icon="plus" onClick={() => setHeaders((h) => [...h, { k: '', v: '' }])}>افزودن هدر</Button>
          </div>
          {headers.length === 0 && <div className="text-[11px] text-muted">مثلاً HTTP-Referer برای OpenRouter یا OpenAI-Organization.</div>}
          <div className="space-y-2">
            {headers.map((h, i) => (
              <div key={i} className="flex gap-2">
                <Input className="ltr" placeholder="Header-Name" value={h.k} onChange={(e) => setHeaders((x) => x.map((y, j) => (j === i ? { ...y, k: e.target.value } : y)))} />
                <Input className="ltr" placeholder={!isNew && provider?.headerNames.includes(h.k) ? '(بدون تغییر)' : 'value'} value={h.v} onChange={(e) => setHeaders((x) => x.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} />
                <IconButton icon="trash" label="حذف هدر" onClick={() => setHeaders((x) => x.filter((_, j) => j !== i))} />
              </div>
            ))}
          </div>
        </div>
      </div>
      {test && <div className={cx('mt-4 rounded-lg border px-3 py-2 text-xs', test.ok ? 'border-ok/30 bg-ok/10 text-ok' : 'border-bad/30 bg-bad/10 text-bad')}>{test.text}</div>}
      {err && <div className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
    </Modal>
  );
}

function KeyModal({ provider, keyItem, onClose, onSaved }: { provider: ProviderView; keyItem?: KeyView; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ label: keyItem?.label ?? `کلید ${provider.keys.length + 1}`, key: '', priority: keyItem?.priority ?? 100, weight: keyItem?.weight ?? 1, rpmLimit: keyItem?.rpmLimit ?? 0 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body: any = { label: form.label, priority: form.priority, weight: form.weight, rpmLimit: form.rpmLimit };
      if (form.key) body.key = form.key;
      if (keyItem) await put(`/api/admin/keys/${keyItem.id}`, body);
      else await post(`/api/admin/providers/${provider.id}/keys`, body);
      toast(keyItem ? 'کلید به‌روزرسانی شد' : 'کلید اضافه شد');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={keyItem ? `ویرایش کلید — ${provider.name}` : `افزودن کلید — ${provider.name}`} footer={<><Button variant="primary" loading={busy} onClick={save} disabled={!keyItem && !form.key}>ذخیره</Button><Button variant="ghost" onClick={onClose}>انصراف</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="نام / برچسب">
          <Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        </Field>
        <Field label={keyItem ? 'کلید جدید (اختیاری)' : 'API Key'} hint={keyItem ? `فعلی: ${keyItem.keyHint} — خالی بگذارید تا تغییر نکند` : 'رمزنگاری‌شده ذخیره می‌شود'}>
          <Input className="ltr" type="password" autoComplete="off" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        </Field>
        <Field label="اولویت" hint="کمتر = زودتر">
          <NumberInput value={form.priority} onChange={(v) => setForm({ ...form, priority: v ?? 100 })} min={0} />
        </Field>
        <Field label="وزن">
          <NumberInput value={form.weight} onChange={(v) => setForm({ ...form, weight: v ?? 1 })} min={1} />
        </Field>
        <Field label="محدودیت درخواست در دقیقه" hint="۰ = نامحدود">
          <NumberInput value={form.rpmLimit} onChange={(v) => setForm({ ...form, rpmLimit: v ?? 0 })} min={0} />
        </Field>
      </div>
      {err && <div className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
    </Modal>
  );
}

function ErrorsModal({ provider, onClose }: { provider: ProviderView; onClose: () => void }) {
  const { data, loading } = useApi<any>(`/api/admin/providers/${provider.id}/errors`);
  return (
    <Modal open wide onClose={onClose} title={`خطاهای اخیر — ${provider.name}`}>
      {loading ? (
        <Loading />
      ) : !data?.items?.length ? (
        <EmptyState icon="check" title="خطایی ثبت نشده است" />
      ) : (
        <ul className="space-y-2">
          {data.items.map((e: any, i: number) => (
            <li key={i} className="rounded-lg bg-panel2 px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="ltr font-medium">{e.model}</span>
                <span className="flex items-center gap-2 text-muted">{dateTime(e.ts)} <Badge tone="bad">{fa(e.status)}</Badge></span>
              </div>
              <div className="ltr mt-1 break-words text-muted">{e.error}</div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
