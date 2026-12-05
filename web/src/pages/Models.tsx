import { useMemo, useState } from 'react';
import { useApi } from '../lib/hooks';
import { del, post, put } from '../lib/api';
import { fa, ms, usd, compact } from '../lib/format';
import { TestResultView, TestStatusBadge } from '../components/TestResult';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconButton, Input, Loading, Modal, NumberInput, PageHeader, SearchInput, Select, Tabs, Toggle, useConfirm, useToast, cx } from '../components/ui';

const CATEGORIES: Record<string, string> = { chat: 'چت', embedding: 'Embedding', image: 'تصویر', audio: 'صوت', other: 'سایر' };
const CAPS: Array<{ key: string; label: string }> = [
  { key: 'streaming', label: 'Streaming' },
  { key: 'tools', label: 'Tools' },
  { key: 'vision', label: 'Vision' },
  { key: 'json', label: 'JSON' },
  { key: 'reasoning', label: 'Reasoning' }
];
const STRATEGY_LABELS: Record<string, string> = {
  priority: 'اولویت',
  round_robin: 'نوبتی (Round Robin)',
  weighted: 'وزنی',
  least_latency: 'کمترین تأخیر',
  cost: 'کمترین هزینه',
  health: 'بر اساس سلامت'
};
export { STRATEGY_LABELS };

interface ModelRow {
  id: number;
  providerId: number;
  providerName: string;
  providerEnabled: boolean;
  upstreamId: string;
  publicName: string;
  displayName: string | null;
  category: string;
  enabled: boolean;
  priority: number;
  weight: number;
  caps: Record<string, boolean | undefined>;
  priceInput: number | null;
  priceOutput: number | null;
  contextLength: number | null;
  fallbackModel: string | null;
  source: string;
  testStatus: string | null;
  testAt: number | null;
  testLatencyMs: number | null;
  testError: string | null;
}

export function ModelsPage() {
  const [tab, setTab] = useState<'models' | 'aliases'>('models');
  return (
    <>
      <PageHeader eyebrow="Models & aliases" title="مدل‌ها" desc="مدل‌های هر Provider، قابلیت‌ها، قیمت و مدل جایگزین؛ و نام‌های مستعار (Alias) برای هدایت یک نام به یک یا چند مقصد." actions={<Tabs value={tab} onChange={setTab} items={[{ value: 'models', label: 'مدل‌ها' }, { value: 'aliases', label: 'Aliasها' }]} />} />
      {tab === 'models' ? <ModelsTab /> : <AliasesTab />}
    </>
  );
}

function ModelsTab() {
  const { data, error, loading, reload } = useApi<ModelRow[]>('/api/admin/models');
  const providers = useApi<any[]>('/api/admin/providers');
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [prov, setProv] = useState('');
  const [cat, setCat] = useState('');
  const [status, setStatus] = useState('');
  const [access, setAccess] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<ModelRow | 'new' | null>(null);
  const [testing, setTesting] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<{ model: string; r: any } | null>(null);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data ?? []).filter(
      (m) =>
        (!s || m.publicName.toLowerCase().includes(s) || (m.displayName ?? '').toLowerCase().includes(s)) &&
        (!prov || String(m.providerId) === prov) &&
        (!cat || m.category === cat) &&
        (!status || (status === 'on' ? m.enabled : !m.enabled)) &&
        (!access || (access === 'untested' ? !m.testStatus : access === 'ok' ? m.testStatus === 'ok' : !!m.testStatus && m.testStatus !== 'ok'))
    );
  }, [data, q, prov, cat, status, access]);

  // Refresh: re-read /v1/models (or the adapter's equivalent) from every enabled provider
  const refreshAll = async (pruneMissing: boolean) => {
    const list = (providers.data ?? []).filter((p) => p.enabled && (!prov || String(p.id) === prov));
    if (!list.length) return toast('Provider فعالی وجود ندارد', 'bad');
    if (pruneMissing && !(await confirm({ title: 'همگام‌سازی کامل', message: 'مدل‌های «خودکار» که Provider دیگر گزارش نمی‌کند حذف می‌شوند (مدل‌های دستی حفظ می‌شوند). ادامه می‌دهید؟', confirmText: 'همگام‌سازی', danger: true }))) return;
    setSyncing(true);
    const out: string[] = [];
    let missing = 0;
    for (const p of list) {
      try {
        const r = await post(`/api/admin/providers/${p.id}/sync-models`, { pruneMissing });
        out.push(`${p.name}: ${fa(r.added)} جدید${r.removed ? `، ${fa(r.removed)} حذف` : ''}`);
        missing += r.missing ?? 0;
      } catch (e) {
        out.push(`${p.name}: خطا`);
        toast(`${p.name}: ${(e as Error).message}`, 'bad');
      }
    }
    setSyncing(false);
    toast(out.join(' · ') + (missing ? ` — ${fa(missing)} مدل دیگر گزارش نمی‌شوند` : ''));
    reload();
  };

  const testSelected = async () => {
    setSyncing(true);
    try {
      const r = await post('/api/admin/model-tests/batch', { modelIds: [...selected], onlyEnabled: false });
      const ok = r.results.filter((x: any) => x.success && x.valid).length;
      toast(`تست گروهی: ${fa(ok)} از ${fa(r.results.length)} مدل در دسترس`, ok === r.results.length ? 'ok' : 'bad');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setSyncing(false);
    }
  };

  const bulk = async (action: 'enable' | 'disable' | 'delete') => {
    if (action === 'delete' && !(await confirm({ title: 'حذف مدل‌ها', message: `${fa(selected.size)} مدل حذف شود؟`, confirmText: 'حذف', danger: true }))) return;
    try {
      const r = await post('/api/admin/models/bulk', { ids: [...selected], action });
      toast(`${fa(r.affected)} مدل به‌روزرسانی شد`);
      setSelected(new Set());
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };

  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <>
      <ErrorBanner error={error} onRetry={reload} />
      <Card bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchInput value={q} onChange={setQ} placeholder="جست‌وجوی مدل…" />
          <Select className="w-auto" value={prov} onChange={(e) => setProv(e.target.value)} aria-label="فیلتر Provider">
            <option value="">همهٔ Providerها</option>
            {providers.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Select className="w-auto" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="فیلتر دسته">
            <option value="">همهٔ دسته‌ها</option>
            {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Select className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="فیلتر وضعیت">
            <option value="">همهٔ وضعیت‌ها</option>
            <option value="on">فعال</option>
            <option value="off">غیرفعال</option>
          </Select>
          <Select className="w-auto" value={access} onChange={(e) => setAccess(e.target.value)} aria-label="فیلتر دسترسی">
            <option value="">همهٔ دسترسی‌ها</option>
            <option value="ok">در دسترس</option>
            <option value="bad">خطا / نامعتبر</option>
            <option value="untested">تست‌نشده</option>
          </Select>
          <Button icon="refresh" loading={syncing} onClick={() => refreshAll(false)} className="mr-auto" title="دریافت دوبارهٔ فهرست مدل‌ها از Providerها">Refresh مدل‌ها</Button>
          <Button variant="ghost" icon="sync" disabled={syncing} onClick={() => refreshAll(true)} title="حذف مدل‌هایی که Provider دیگر گزارش نمی‌کند">همگام‌سازی کامل</Button>
          <Button variant="primary" icon="plus" onClick={() => setEditing('new')} disabled={!providers.data?.length}>افزودن دستی</Button>
        </div>
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-accent/5 px-3 py-2 text-xs">
            <span>{fa(selected.size)} مورد انتخاب شده</span>
            <Button size="sm" icon="play" loading={syncing} onClick={testSelected}>تست دسترسی</Button>
            <Button size="sm" onClick={() => bulk('enable')}>فعال‌سازی</Button>
            <Button size="sm" onClick={() => bulk('disable')}>غیرفعال‌سازی</Button>
            <Button size="sm" variant="danger" onClick={() => bulk('delete')}>حذف</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>لغو انتخاب</Button>
          </div>
        )}
        {loading && !data ? (
          <Loading />
        ) : !rows.length ? (
          <EmptyState icon="models" title={data?.length ? 'نتیجه‌ای یافت نشد' : 'مدلی ثبت نشده است'} desc={data?.length ? undefined : 'از صفحهٔ Providerها «دریافت مدل‌ها» را بزنید یا مدلی را دستی اضافه کنید.'} />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th className="w-8"><input type="checkbox" aria-label="انتخاب همه" checked={allChecked} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>
                  <th>مدل</th>
                  <th>دسترسی</th>
                  <th>دسته</th>
                  <th>قابلیت‌ها</th>
                  <th>اولویت</th>
                  <th>قیمت (هر ۱M)</th>
                  <th>Context</th>
                  <th>جایگزین</th>
                  <th>فعال</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id} className={cx(!m.enabled && 'opacity-60')}>
                    <td><input type="checkbox" aria-label="انتخاب" checked={selected.has(m.id)} onChange={(e) => { const s = new Set(selected); e.target.checked ? s.add(m.id) : s.delete(m.id); setSelected(s); }} /></td>
                    <td className="min-w-[200px]">
                      <div className="ltr font-medium">{m.publicName}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
                        {m.displayName && <span className="ltr">«{m.displayName}»</span>}
                        <Badge>{m.source === 'auto' ? 'خودکار' : 'دستی'}</Badge>
                        {m.enabled && m.providerEnabled ? (
                          <span title="در /v1/models و /models دیده می‌شود و از طریق API قابل اجراست"><Badge tone="ok">قابل اجرا در API</Badge></span>
                        ) : (
                          <span title="فقط در فهرست پنل؛ کلاینت‌ها (مثل Hermes) آن را نمی‌بینند و درخواست به آن مسیریابی نمی‌شود"><Badge tone="warn">{!m.providerEnabled ? 'Provider غیرفعال — فقط فهرست' : 'غیرفعال — فقط فهرست'}</Badge></span>
                        )}
                      </div>
                    </td>
                    <td title={m.testError ?? undefined}>
                      <TestStatusBadge status={m.testStatus} at={m.testAt} />
                      {m.testLatencyMs != null && <div className="num text-[10px] text-muted">{ms(m.testLatencyMs)}</div>}
                    </td>
                    <td>{CATEGORIES[m.category] ?? m.category}</td>
                    <td>
                      <div className="flex max-w-[180px] flex-wrap gap-1">
                        {CAPS.filter((c) => m.caps[c.key] !== undefined).map((c) => (
                          <Badge key={c.key} tone={m.caps[c.key] ? 'accent' : 'default'}>{m.caps[c.key] ? '' : '✕ '}{c.label}</Badge>
                        ))}
                      </div>
                    </td>
                    <td className="num">{fa(m.priority)}</td>
                    <td className="num ltr whitespace-nowrap text-left text-xs">{m.priceInput != null || m.priceOutput != null ? `${usd(m.priceInput ?? 0)} / ${usd(m.priceOutput ?? 0)}` : '—'}</td>
                    <td className="num">{m.contextLength ? compact(m.contextLength) : '—'}</td>
                    <td className="ltr text-xs">{m.fallbackModel ?? '—'}</td>
                    <td><Toggle checked={m.enabled} label="فعال" onChange={async (v) => { try { await put(`/api/admin/models/${m.id}`, { enabled: v }); reload(); } catch (e) { toast((e as Error).message, 'bad'); } }} /></td>
                    <td>
                      <div className="flex justify-end gap-0.5">
                        <IconButton icon={testing === m.id ? 'refresh' : 'play'} label="تست دسترسی واقعی" disabled={testing !== null} className={cx(testing === m.id && 'animate-spin')} onClick={async () => {
                          setTesting(m.id);
                          try {
                            const r = await post(`/api/admin/models/${m.id}/test`);
                            setTestResult({ model: m.publicName, r });
                            reload();
                          } catch (e) {
                            toast((e as Error).message, 'bad');
                          } finally {
                            setTesting(null);
                          }
                        }} />
                        <IconButton icon="edit" label="ویرایش" onClick={() => setEditing(m)} />
                        <IconButton icon="trash" label="حذف" className="hover:text-bad" onClick={async () => {
                          if (await confirm({ title: 'حذف مدل', message: `مدل ${m.publicName} حذف شود؟`, confirmText: 'حذف', danger: true })) {
                            try { await del(`/api/admin/models/${m.id}`); toast('مدل حذف شد'); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
                          }
                        }} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <ModelModal model={editing === 'new' ? null : editing} providers={providers.data ?? []} allModels={data ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {testResult && (
        <Modal open onClose={() => setTestResult(null)} title={`نتیجهٔ تست — ${testResult.model}`}>
          <TestResultView r={testResult.r} />
        </Modal>
      )}
    </>
  );
}

function CapSelect({ value, onChange }: { value: boolean | undefined; onChange: (v: boolean | undefined) => void }) {
  return (
    <Select value={value === undefined ? '' : value ? '1' : '0'} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === '1')}>
      <option value="">نامشخص</option>
      <option value="1">دارد</option>
      <option value="0">ندارد</option>
    </Select>
  );
}

function ModelModal({ model, providers, allModels, onClose, onSaved }: { model: ModelRow | null; providers: any[]; allModels: ModelRow[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    providerId: model?.providerId ?? providers[0]?.id,
    upstreamId: model?.upstreamId ?? '',
    displayName: model?.displayName ?? '',
    category: model?.category ?? 'chat',
    enabled: model?.enabled ?? true,
    priority: model?.priority ?? 100,
    weight: model?.weight ?? 1,
    caps: { ...(model?.caps ?? { streaming: true }) } as Record<string, boolean | undefined>,
    priceInput: model?.priceInput ?? null,
    priceOutput: model?.priceOutput ?? null,
    contextLength: model?.contextLength ?? null,
    fallbackModel: model?.fallbackModel ?? ''
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const caps = Object.fromEntries(Object.entries(f.caps).filter(([, v]) => v !== undefined));
      const body: any = {
        upstreamId: f.upstreamId.trim(),
        displayName: f.displayName.trim() || null,
        category: f.category,
        enabled: f.enabled,
        priority: f.priority,
        weight: f.weight,
        caps,
        priceInput: f.priceInput,
        priceOutput: f.priceOutput,
        contextLength: f.contextLength,
        fallbackModel: f.fallbackModel.trim() || null
      };
      if (model) await put(`/api/admin/models/${model.id}`, body);
      else await post('/api/admin/models', { ...body, providerId: Number(f.providerId) });
      toast(model ? 'مدل ذخیره شد' : 'مدل اضافه شد');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open wide onClose={onClose} title={model ? `ویرایش ${model.publicName}` : 'افزودن مدل'} footer={<><Button variant="primary" loading={busy} onClick={save} disabled={!f.upstreamId.trim()}>ذخیره</Button><Button variant="ghost" onClick={onClose}>انصراف</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Provider">
          <Select value={f.providerId} disabled={!!model} onChange={(e) => setF({ ...f, providerId: Number(e.target.value) })}>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="شناسهٔ مدل در Provider" hint="دقیقاً همان نامی که Provider می‌شناسد">
          <Input className="ltr" value={f.upstreamId} onChange={(e) => setF({ ...f, upstreamId: e.target.value })} placeholder="gpt-4o-mini" />
        </Field>
        <Field label="نام نمایشی / نام دوم (اختیاری)" hint="کلاینت‌ها می‌توانند با این نام هم مدل را صدا بزنند">
          <Input className="ltr" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </Field>
        <Field label="دسته">
          <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="اولویت" hint="کمتر = زودتر (بین Providerهای یک مدل)">
          <NumberInput value={f.priority} onChange={(v) => setF({ ...f, priority: v ?? 100 })} min={0} />
        </Field>
        <Field label="وزن">
          <NumberInput value={f.weight} onChange={(v) => setF({ ...f, weight: v ?? 1 })} min={1} />
        </Field>
        <Field label="قیمت ورودی ($ / ۱M توکن)" hint="فقط اگر اطلاعات معتبر دارید">
          <NumberInput value={f.priceInput} onChange={(v) => setF({ ...f, priceInput: v })} min={0} step={0.01} />
        </Field>
        <Field label="قیمت خروجی ($ / ۱M توکن)">
          <NumberInput value={f.priceOutput} onChange={(v) => setF({ ...f, priceOutput: v })} min={0} step={0.01} />
        </Field>
        <Field label="طول Context">
          <NumberInput value={f.contextLength} onChange={(v) => setF({ ...f, contextLength: v })} min={0} />
        </Field>
        <Field label="مدل جایگزین (Fallback)" hint="اگر همهٔ مسیرهای این مدل شکست بخورند">
          <Input className="ltr" list="model-names" value={f.fallbackModel} onChange={(e) => setF({ ...f, fallbackModel: e.target.value })} placeholder="provider/model یا alias" />
          <datalist id="model-names">{allModels.map((m) => <option key={m.id} value={m.publicName} />)}</datalist>
        </Field>
        <div className="sm:col-span-2">
          <span className="label">قابلیت‌ها</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {CAPS.map((c) => (
              <label key={c.key} className="block text-xs">
                <span className="mb-1 block text-muted">{c.label}</span>
                <CapSelect value={f.caps[c.key]} onChange={(v) => setF({ ...f, caps: { ...f.caps, [c.key]: v } })} />
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-muted">اگر قابلیتی «ندارد» باشد، درخواست‌هایی که به آن نیاز دارند به این مدل ارسال نمی‌شوند.</p>
        </div>
        <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm">فعال</span>
          <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} />
        </div>
      </div>
      {err && <div className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
    </Modal>
  );
}

function AliasesTab() {
  const { data, error, loading, reload } = useApi<any[]>('/api/admin/aliases');
  const models = useApi<ModelRow[]>('/api/admin/models');
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  return (
    <>
      <ErrorBanner error={error} onRetry={reload} />
      <Card title="نام‌های مستعار" action={<Button variant="primary" size="sm" icon="plus" onClick={() => setEditing('new')}>Alias جدید</Button>} bodyClass="p-0">
        {loading && !data ? (
          <Loading />
        ) : !data?.length ? (
          <EmptyState icon="models" title="Aliasی تعریف نشده است" desc="مثال: gpt-6 ← provider-a/model-x. اگر چند مقصد تعریف کنید، به ترتیب به‌عنوان زنجیرهٔ Fallback استفاده می‌شوند." />
        ) : (
          <ul className="divide-y divide-line">
            {data.map((a) => (
              <li key={a.id} className={cx('flex flex-wrap items-center gap-3 px-4 py-3', !a.enabled && 'opacity-60')}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ltr font-semibold">{a.name}</span>
                    {a.strategy && <Badge tone="blue">{STRATEGY_LABELS[a.strategy] ?? a.strategy}</Badge>}
                  </div>
                  <div className="ltr mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
                    {a.targets.map((t: string, i: number) => (
                      <span key={i} className="flex items-center gap-1">
                        {i > 0 && <span className="text-muted">→</span>}
                        <code className="rounded bg-panel2 px-1.5 py-0.5">{t}</code>
                      </span>
                    ))}
                  </div>
                  {a.description && <div className="mt-1 text-xs text-muted">{a.description}</div>}
                </div>
                <Toggle checked={a.enabled} label="فعال" onChange={async (v) => { await put(`/api/admin/aliases/${a.id}`, { enabled: v }); reload(); }} />
                <IconButton icon="edit" label="ویرایش" onClick={() => setEditing(a)} />
                <IconButton icon="trash" label="حذف" className="hover:text-bad" onClick={async () => {
                  if (await confirm({ title: 'حذف Alias', message: `Alias «${a.name}» حذف شود؟`, confirmText: 'حذف', danger: true })) { await del(`/api/admin/aliases/${a.id}`); toast('حذف شد'); reload(); }
                }} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <AliasModal alias={editing === 'new' ? null : editing} models={models.data ?? []} aliases={data ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function AliasModal({ alias, models, aliases, onClose, onSaved }: { alias: any | null; models: ModelRow[]; aliases: any[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(alias?.name ?? '');
  const [targets, setTargets] = useState<string[]>(alias?.targets ?? ['']);
  const [strategy, setStrategy] = useState<string>(alias?.strategy ?? '');
  const [description, setDescription] = useState(alias?.description ?? '');
  const [enabled, setEnabled] = useState<boolean>(alias?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const options = useMemo(() => [...new Set([...models.map((m) => m.publicName), ...models.map((m) => m.upstreamId), ...aliases.filter((a) => a.id !== alias?.id).map((a) => a.name)])], [models, aliases, alias]);
  const move = (i: number, d: number) => setTargets((t) => { const n = [...t]; const j = i + d; if (j < 0 || j >= n.length) return n; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = { name: name.trim(), targets: targets.map((t) => t.trim()).filter(Boolean), strategy: strategy || null, description: description.trim() || null, enabled };
      if (alias) await put(`/api/admin/aliases/${alias.id}`, body);
      else await post('/api/admin/aliases', body);
      toast('Alias ذخیره شد');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={alias ? `ویرایش ${alias.name}` : 'Alias جدید'} footer={<><Button variant="primary" loading={busy} onClick={save}>ذخیره</Button><Button variant="ghost" onClick={onClose}>انصراف</Button></>}>
      <div className="space-y-4">
        <Field label="نام Alias" hint="نامی که کلاینت‌ها در فیلد model ارسال می‌کنند">
          <Input className="ltr" value={name} onChange={(e) => setName(e.target.value)} placeholder="gpt-6" />
        </Field>
        <div>
          <span className="label">مقصدها (به ترتیب؛ بقیه به‌عنوان Fallback)</span>
          <datalist id="alias-targets">{options.map((o) => <option key={o} value={o} />)}</datalist>
          <div className="space-y-2">
            {targets.map((t, i) => (
              <div key={i} className="flex items-center gap-1">
                <span className="num w-5 text-center text-xs text-muted">{fa(i + 1)}</span>
                <Input className="ltr" list="alias-targets" value={t} onChange={(e) => setTargets((x) => x.map((y, j) => (j === i ? e.target.value : y)))} placeholder="provider/model" />
                <IconButton icon="chevron" label="بالا" className="rotate-90" onClick={() => move(i, -1)} />
                <IconButton icon="chevron" label="پایین" className="-rotate-90" onClick={() => move(i, 1)} />
                <IconButton icon="trash" label="حذف" onClick={() => setTargets((x) => x.filter((_, j) => j !== i))} disabled={targets.length === 1} />
              </div>
            ))}
          </div>
          <Button size="sm" variant="ghost" icon="plus" className="mt-2" onClick={() => setTargets((t) => [...t, ''])}>افزودن مقصد</Button>
        </div>
        <Field label="استراتژی اختصاصی (اختیاری)" hint="برای انتخاب بین Providerهای هر مقصد">
          <Select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
            <option value="">پیش‌فرض Router</option>
            {Object.entries(STRATEGY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="توضیح">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm">فعال</span>
          <Toggle checked={enabled} onChange={setEnabled} />
        </div>
      </div>
      {err && <div className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
    </Modal>
  );
}
