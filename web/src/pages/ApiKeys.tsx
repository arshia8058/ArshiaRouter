import { useMemo, useState } from 'react';
import { useApi } from '../lib/hooks';
import { BASE, del, post, put } from '../lib/api';
import { ago, compact, copyText, dateTime, dayOnly, fa, ms, pct, timeOnly, usd } from '../lib/format';
import { AreaChart } from '../components/charts';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconButton, Input, Loading, Modal, NumberInput, PageHeader, SearchInput, StatCard, Tabs, useConfirm, useToast, cx } from '../components/ui';

interface ApiKeyRow {
  id: number;
  name: string;
  prefix: string;
  status: 'active' | 'revoked';
  createdAt: number;
  expiresAt: number | null;
  rpmLimit: number;
  dailyRequestLimit: number;
  tokenLimit: number;
  allowedModels: string[];
  requestsTotal: number;
  tokensTotal: number;
  costTotal: number;
  lastUsedAt: number | null;
}

function keyState(k: ApiKeyRow): { label: string; tone: 'ok' | 'bad' | 'warn' } {
  if (k.status === 'revoked') return { label: 'لغوشده', tone: 'bad' };
  if (k.expiresAt && k.expiresAt <= Date.now()) return { label: 'منقضی', tone: 'warn' };
  if (k.tokenLimit && k.tokensTotal >= k.tokenLimit) return { label: 'سقف مصرف پر', tone: 'warn' };
  return { label: 'فعال', tone: 'ok' };
}

export function ApiKeysPage() {
  const { data, error, loading, reload } = useApi<ApiKeyRow[]>('/api/admin/api-keys', { interval: 20_000 });
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<ApiKeyRow | 'new' | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const [usageFor, setUsageFor] = useState<ApiKeyRow | null>(null);

  const rows = useMemo(() => (data ?? []).filter((k) => !q || k.name.toLowerCase().includes(q.toLowerCase()) || k.prefix.includes(q)), [data, q]);

  const act = async (fn: () => Promise<any>, msg: string) => {
    try {
      await fn();
      toast(msg);
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };

  return (
    <>
      <PageHeader eyebrow="Access keys" title="کلیدهای API" desc="کلیدهایی که کلاینت‌ها برای استفاده از Router ارسال می‌کنند. کلید فقط یک‌بار هنگام ساخت نمایش داده می‌شود و به‌صورت hash ذخیره می‌شود." actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>ساخت کلید</Button>} />
      <ErrorBanner error={error} onRetry={reload} />
      <Card bodyClass="p-0">
        <div className="flex items-center gap-2 border-b border-line p-3">
          <SearchInput value={q} onChange={setQ} placeholder="جست‌وجوی نام یا پیشوند…" />
        </div>
        {loading && !data ? (
          <Loading />
        ) : !rows.length ? (
          <EmptyState icon="keys" title={data?.length ? 'نتیجه‌ای یافت نشد' : 'کلیدی ساخته نشده است'} desc={data?.length ? undefined : 'برای استفاده از /v1 یک کلید بسازید.'} action={!data?.length && <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>ساخت کلید</Button>} />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr><th>نام</th><th>وضعیت</th><th>محدودیت‌ها</th><th>مصرف</th><th>مدل‌های مجاز</th><th>انقضا</th><th>آخرین استفاده</th><th></th></tr>
              </thead>
              <tbody>
                {rows.map((k) => {
                  const st = keyState(k);
                  return (
                    <tr key={k.id}>
                      <td className="min-w-[150px]">
                        <div className="font-medium">{k.name}</div>
                        <code className="ltr text-[11px] text-muted">{k.prefix}…</code>
                        <div className="text-[10px] text-muted">ساخت: {dateTime(k.createdAt)}</div>
                      </td>
                      <td><Badge tone={st.tone}>{st.label}</Badge></td>
                      <td className="whitespace-nowrap text-xs text-muted">
                        <div>RPM: {k.rpmLimit ? fa(k.rpmLimit) : '∞'}</div>
                        <div>روزانه: {k.dailyRequestLimit ? fa(k.dailyRequestLimit) : '∞'}</div>
                        <div>توکن: {k.tokenLimit ? compact(k.tokenLimit) : '∞'}</div>
                      </td>
                      <td className="min-w-[130px] text-xs">
                        <div>{fa(k.requestsTotal)} درخواست</div>
                        <div>{compact(k.tokensTotal)} توکن · <span className="ltr">{usd(k.costTotal)}</span></div>
                        {k.tokenLimit > 0 && (
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-panel2"><div className={cx('h-full rounded-full', k.tokensTotal >= k.tokenLimit ? 'bg-bad' : 'bg-accent')} style={{ width: `${Math.min(100, (k.tokensTotal / k.tokenLimit) * 100)}%` }} /></div>
                        )}
                      </td>
                      <td className="max-w-[180px] text-xs">{k.allowedModels.length ? <div className="ltr flex flex-wrap gap-1">{k.allowedModels.slice(0, 4).map((m) => <code key={m} className="rounded bg-panel2 px-1">{m}</code>)}{k.allowedModels.length > 4 && <span>+{fa(k.allowedModels.length - 4)}</span>}</div> : <span className="text-muted">همه</span>}</td>
                      <td className="whitespace-nowrap text-xs">{k.expiresAt ? dateTime(k.expiresAt) : 'بدون انقضا'}</td>
                      <td className="whitespace-nowrap text-xs text-muted">{ago(k.lastUsedAt)}</td>
                      <td>
                        <div className="flex justify-end gap-0.5">
                          <IconButton icon="analytics" label="آمار مصرف" onClick={() => setUsageFor(k)} />
                          <IconButton icon="edit" label="ویرایش" onClick={() => setEditing(k)} />
                          {k.status === 'active' ? (
                            <IconButton icon="shield" label="لغو کلید" className="hover:text-bad" onClick={async () => { if (await confirm({ title: 'لغو کلید', message: `کلید «${k.name}» بلافاصله از کار می‌افتد. بعداً می‌توانید دوباره فعالش کنید.`, confirmText: 'لغو کلید', danger: true })) act(() => put(`/api/admin/api-keys/${k.id}`, { status: 'revoked' }), 'کلید لغو شد'); }} />
                          ) : (
                            <IconButton icon="check" label="فعال‌سازی دوباره" className="hover:text-ok" onClick={() => act(() => put(`/api/admin/api-keys/${k.id}`, { status: 'active' }), 'کلید فعال شد')} />
                          )}
                          <IconButton icon="sync" label="ساخت مجدد کلید" onClick={async () => {
                            if (!(await confirm({ title: 'ساخت مجدد کلید', message: 'کلید فعلی باطل و کلید جدیدی ساخته می‌شود. کلاینت‌ها باید کلید جدید را دریافت کنند.', confirmText: 'ساخت مجدد' }))) return;
                            try { const r = await post(`/api/admin/api-keys/${k.id}/regenerate`); setSecret({ name: r.name, secret: r.secret }); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
                          }} />
                          <IconButton icon="refresh" label="صفر کردن مصرف" onClick={async () => { if (await confirm({ title: 'صفر کردن مصرف', message: 'شمارنده‌های درخواست، توکن و هزینهٔ این کلید صفر می‌شوند (تاریخچهٔ درخواست‌ها حفظ می‌شود).', confirmText: 'صفر کن' })) act(() => post(`/api/admin/api-keys/${k.id}/reset-usage`), 'مصرف صفر شد'); }} />
                          <IconButton icon="trash" label="حذف" className="hover:text-bad" onClick={async () => { if (await confirm({ title: 'حذف کلید', message: `کلید «${k.name}» برای همیشه حذف شود؟`, confirmText: 'حذف', danger: true })) act(() => del(`/api/admin/api-keys/${k.id}`), 'کلید حذف شد'); }} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <KeyModal item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(r) => { setEditing(null); if (r?.secret) setSecret({ name: r.name, secret: r.secret }); reload(); }} />}
      {secret && <SecretModal {...secret} onClose={() => setSecret(null)} />}
      {usageFor && <UsageModal item={usageFor} onClose={() => setUsageFor(null)} />}
    </>
  );
}

function toLocalInput(t: number | null): string {
  if (!t) return '';
  const d = new Date(t - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

function KeyModal({ item, onClose, onSaved }: { item: ApiKeyRow | null; onClose: () => void; onSaved: (r?: any) => void }) {
  const models = useApi<any>('/api/admin/models');
  const aliases = useApi<any>('/api/admin/aliases');
  const [f, setF] = useState({ name: item?.name ?? '', rpmLimit: item?.rpmLimit ?? 0, dailyRequestLimit: item?.dailyRequestLimit ?? 0, tokenLimit: item?.tokenLimit ?? 0, expires: toLocalInput(item?.expiresAt ?? null), allowed: (item?.allowedModels ?? []).join('\n') });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const suggestions = useMemo(() => [...(aliases.data ?? []).map((a: any) => a.name), ...(models.data ?? []).map((m: any) => m.publicName)], [models.data, aliases.data]);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = {
        name: f.name.trim(),
        rpmLimit: f.rpmLimit,
        dailyRequestLimit: f.dailyRequestLimit,
        tokenLimit: f.tokenLimit,
        expiresAt: f.expires ? new Date(f.expires).getTime() : null,
        allowedModels: f.allowed.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
      };
      const r = item ? await put(`/api/admin/api-keys/${item.id}`, body) : await post('/api/admin/api-keys', body);
      onSaved(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={item ? `ویرایش کلید ${item.name}` : 'ساخت کلید API'} footer={<><Button variant="primary" loading={busy} disabled={!f.name.trim()} onClick={save}>{item ? 'ذخیره' : 'ساخت'}</Button><Button variant="ghost" onClick={onClose}>انصراف</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="نام" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="مثلاً: اپلیکیشن موبایل" /></Field>
        <Field label="درخواست در دقیقه" hint="۰ = نامحدود"><NumberInput value={f.rpmLimit} onChange={(v) => setF({ ...f, rpmLimit: v ?? 0 })} min={0} /></Field>
        <Field label="درخواست در روز" hint="۰ = نامحدود (روز UTC)"><NumberInput value={f.dailyRequestLimit} onChange={(v) => setF({ ...f, dailyRequestLimit: v ?? 0 })} min={0} /></Field>
        <Field label="سقف مصرف توکن" hint="مجموع توکن ورودی و خروجی؛ ۰ = نامحدود"><NumberInput value={f.tokenLimit} onChange={(v) => setF({ ...f, tokenLimit: v ?? 0 })} min={0} /></Field>
        <Field label="تاریخ انقضا" hint="خالی = بدون انقضا"><Input className="ltr" type="datetime-local" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
        <Field label="مدل‌های مجاز" className="sm:col-span-2" hint="هر خط یک مدل یا Alias؛ از * و الگوی provider/* هم پشتیبانی می‌شود. خالی = همه">
          <textarea className="input ltr min-h-[90px] font-mono text-xs" value={f.allowed} onChange={(e) => setF({ ...f, allowed: e.target.value })} placeholder={'gpt-6\nopenai/*'} />
          {suggestions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {suggestions.slice(0, 12).map((s) => (
                <button key={s} type="button" className="ltr rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-fg" onClick={() => setF((x) => ({ ...x, allowed: x.allowed ? `${x.allowed}\n${s}` : s }))}>+ {s}</button>
              ))}
            </div>
          )}
        </Field>
      </div>
      {err && <div className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
    </Modal>
  );
}

function SecretModal({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  const toast = useToast();
  const base = `${window.location.origin}${BASE}/v1`;
  const curl = `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer ${secret}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"MODEL_NAME","messages":[{"role":"user","content":"سلام"}]}'`;
  return (
    <Modal open onClose={onClose} title={`کلید «${name}» ساخته شد`} footer={<Button variant="primary" onClick={onClose}>کلید را ذخیره کردم</Button>}>
      <div className="space-y-4">
        <div className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn">این کلید فقط همین یک‌بار نمایش داده می‌شود. آن را در جای امنی ذخیره کنید.</div>
        <div className="flex items-center gap-2">
          <code className="ltr flex-1 break-all rounded-lg bg-panel2 px-3 py-2.5 text-xs">{secret}</code>
          <IconButton icon="copy" label="کپی کلید" onClick={async () => toast((await copyText(secret)) ? 'کپی شد' : 'کپی ناموفق بود', 'ok')} />
        </div>
        <div>
          <div className="label">نمونهٔ استفاده</div>
          <pre className="ltr overflow-x-auto rounded-lg bg-panel2 p-3 text-[11px] leading-5">{curl}</pre>
          <div className="mt-1 text-[11px] text-muted">Base URL برای SDKهای OpenAI: <code className="ltr">{base}</code></div>
        </div>
      </div>
    </Modal>
  );
}

/** Real per-key usage, computed from the request log of this key. */
function UsageModal({ item, onClose }: { item: ApiKeyRow; onClose: () => void }) {
  const [range, setRange] = useState<'24h' | '7d' | '30d'>('7d');
  const { data, error, loading } = useApi<any>(`/api/admin/api-keys/${item.id}/usage?range=${range}`, { interval: 30_000 });
  const t = data?.totals ?? {};
  const xLabel = (x: number) => (range === '24h' ? timeOnly(x) : dayOnly(x));
  return (
    <Modal open wide onClose={onClose} title={`مصرف کلید «${item.name}»`}>
      <div className="space-y-4">
        <Tabs value={range} onChange={setRange} items={[{ value: '24h', label: '۲۴ ساعت' }, { value: '7d', label: '۷ روز' }, { value: '30d', label: '۳۰ روز' }]} />
        <ErrorBanner error={error} />
        {loading && !data ? (
          <Loading />
        ) : data ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatCard label="درخواست" value={compact(t.requests)} hint={`موفقیت ${pct(t.success, t.requests)}`} />
              <StatCard label="توکن ورودی / خروجی" value={`${compact(t.promptTokens)} / ${compact(t.completionTokens)}`} />
              <StatCard label="میانگین پاسخ" value={ms(t.avgLatency)} />
              <StatCard label="امروز (UTC)" value={fa(data.today)} hint={item.dailyRequestLimit ? `از سقف ${fa(item.dailyRequestLimit)}` : 'بدون سقف روزانه'} />
            </div>
            <AreaChart data={data.series} xLabel={xLabel} height={150} series={[{ key: 'success', label: 'موفق', color: 'rgb(var(--accent))' }, { key: 'failed', label: 'ناموفق', color: 'rgb(var(--bad))' }]} />
            {data.models.length > 0 && (
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>مدل</th><th>درخواست</th><th>موفقیت</th><th>توکن</th><th>هزینه</th></tr></thead>
                  <tbody>{data.models.map((m: any) => (<tr key={m.model}><td className="ltr text-xs">{m.model}</td><td className="num">{fa(m.requests)}</td><td className="num">{pct(m.success, m.requests)}</td><td className="num">{compact((m.promptTokens ?? 0) + (m.completionTokens ?? 0))}</td><td className="num ltr text-left">{usd(m.cost)}</td></tr>))}</tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
