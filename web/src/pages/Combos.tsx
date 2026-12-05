import { Fragment, useMemo, useState } from 'react';
import { useApi } from '../lib/hooks';
import { del, post, put } from '../lib/api';
import { ago, dateTime, fa, ms, pct } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconButton, Input, Loading, Modal, NumberInput, PageHeader, Pagination, Select, Textarea, Toggle, useConfirm, useToast, cx } from '../components/ui';

interface ComboTarget {
  target: string;
  resolved: boolean;
  candidates: number;
}

interface Combo {
  id: number;
  name: string;
  description: string | null;
  enabled: boolean;
  models: string[];
  retries: number | null;
  timeoutMs: number;
  failover: 'default' | 'any' | 'none';
  createdAt: number;
  targets: ComboTarget[];
  stats: { runs: number; ok: number; avgLatencyMs: number; lastTs: number | null; lastModel: string | null; lastSuccess: boolean | null };
}

const FAILOVER: Record<string, { label: string; desc: string }> = {
  default: { label: 'استاندارد', desc: 'روی خطاهای سمت Provider (Timeout، ۵xx، 429، اتمام اعتبار، خطای کلید، 404 مدل) به مدل بعدی می‌رود؛ خطای 4xx درخواست متوقف می‌شود.' },
  any: { label: 'هر خطا', desc: 'حتی روی خطاهای 4xx (مثلاً context بیش از حد یا پارامتر پشتیبانی‌نشده) هم مدل بعدی امتحان می‌شود.' },
  none: { label: 'بدون Failover', desc: 'فقط مدل اصلی (با Retry و کلیدهای مختلف همان Provider) استفاده می‌شود.' }
};

export function CombosPage() {
  const { data, error, loading, reload } = useApi<Combo[]>('/api/admin/combos', { interval: 15_000 });
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Combo | 'new' | null>(null);
  const [testing, setTesting] = useState<Combo | null>(null);
  const [historyFor, setHistoryFor] = useState<string>('');
  const [historyKey, setHistoryKey] = useState(0);

  return (
    <>
      <PageHeader
        eyebrow="Combo models"
        title="Combo Models"
        desc="یک نام واحد برای زنجیرهٔ مرتبی از مدل‌ها (از Providerهای مختلف). مدل اول اصلی است؛ اگر خطا بدهد یا در دسترس نباشد Router طبق تنظیمات Combo سراغ مدل‌های جایگزین می‌رود."
        actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Combo جدید</Button>}
      />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : !data?.length ? (
        <Card>
          <EmptyState icon="combo" title="هنوز Comboی ساخته نشده" desc="مثلاً «smart» = مدل اصلی شما ← مدل ارزان‌تر ← مدل رایگان. کلاینت‌ها فقط model: «smart» می‌فرستند." action={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>ساخت اولین Combo</Button>} />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.map((c) => (
            <div key={c.id} className={cx('card card-hover flex animate-fadeIn flex-col p-4', !c.enabled && 'opacity-60')}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-sm font-bold text-accent">{c.name.slice(0, 2).toUpperCase()}</span>
                    <button className="ltr truncate text-[15px] font-bold hover:text-accent" title="کپی نام" onClick={() => { navigator.clipboard?.writeText(c.name); toast('نام Combo کپی شد'); }}>{c.name}</button>
                  </div>
                  {c.description && <div className="mt-1 line-clamp-2 text-xs text-muted">{c.description}</div>}
                </div>
                <Toggle checked={c.enabled} label="فعال" onChange={async (v) => { try { await put(`/api/admin/combos/${c.id}`, { enabled: v }); reload(); } catch (e) { toast((e as Error).message, 'bad'); } }} />
              </div>
              <ol className="mt-3 space-y-1.5">
                {c.targets.map((t, i) => (
                  <li key={i} className="flex items-center gap-2 rounded-lg border border-line bg-panel2/50 px-2.5 py-1.5 text-xs">
                    <span className={cx('num flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold', i === 0 ? 'bg-accent text-white' : 'bg-line text-muted')}>{fa(i + 1)}</span>
                    <span className="ltr min-w-0 flex-1 truncate">{t.target}</span>
                    {i === 0 ? <Badge tone="accent">اصلی</Badge> : <Badge>جایگزین</Badge>}
                    {!t.resolved ? <Badge tone="bad">یافت نشد</Badge> : t.candidates === 0 ? <Badge tone="warn">در دسترس نیست</Badge> : null}
                  </li>
                ))}
              </ol>
              <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                <Badge>Retry: {c.retries == null ? 'پیش‌فرض' : fa(c.retries)}</Badge>
                <Badge>Timeout: {c.timeoutMs ? ms(c.timeoutMs) : 'پیش‌فرض'}</Badge>
                <Badge tone={c.failover === 'none' ? 'warn' : 'blue'}>Failover: {FAILOVER[c.failover].label}</Badge>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
                <div><div className="num text-sm font-bold">{fa(c.stats.runs)}</div><div className="text-[10px] text-muted">اجرا</div></div>
                <div><div className="num text-sm font-bold">{c.stats.runs ? pct(c.stats.ok, c.stats.runs) : '—'}</div><div className="text-[10px] text-muted">موفقیت</div></div>
                <div><div className="num text-sm font-bold">{c.stats.runs ? ms(c.stats.avgLatencyMs) : '—'}</div><div className="text-[10px] text-muted">میانگین</div></div>
              </div>
              {c.stats.lastTs && (
                <div className="mt-2 truncate text-[11px] text-muted">
                  آخرین اجرا {ago(c.stats.lastTs)}: <span className={cx('ltr', c.stats.lastSuccess ? 'text-ok' : 'text-bad')}>{c.stats.lastModel ?? 'ناموفق'}</span>
                </div>
              )}
              <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
                <Button size="sm" variant="primary" icon="play" disabled={!c.enabled} onClick={() => setTesting(c)}>تست</Button>
                <Button size="sm" icon="edit" onClick={() => setEditing(c)}>ویرایش</Button>
                <Button size="sm" variant="ghost" icon="logs" onClick={() => { setHistoryFor(String(c.id)); document.getElementById('combo-history')?.scrollIntoView({ behavior: 'smooth' }); }}>تاریخچه</Button>
                <IconButton icon="trash" label="حذف" className="mr-auto hover:text-bad" onClick={async () => {
                  if (await confirm({ title: 'حذف Combo', message: `Combo «${c.name}» و تاریخچهٔ اجرای آن حذف شود؟ کلاینت‌هایی که از این نام استفاده می‌کنند خطای 404 می‌گیرند.`, confirmText: 'حذف', danger: true })) {
                    try { await del(`/api/admin/combos/${c.id}`); toast('حذف شد'); reload(); setHistoryKey((k) => k + 1); } catch (e) { toast((e as Error).message, 'bad'); }
                  }
                }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <UsageHint />
      <History key={historyKey} combos={data ?? []} comboId={historyFor} setComboId={setHistoryFor} />

      {editing && <ComboModal combo={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {testing && <TestModal combo={testing} onClose={() => { setTesting(null); reload(); setHistoryKey((k) => k + 1); }} />}
    </>
  );
}

function UsageHint() {
  return (
    <Card title="استفاده از Combo در کلاینت‌ها" className="mt-4">
      <p className="mb-2 text-xs leading-6 text-muted">
        نام Combo را به‌جای نام مدل بفرستید. Comboهای فعال در <span className="ltr">GET /v1/models</span> هم فهرست می‌شوند. هدر پاسخ <span className="ltr">x-arshiarouter-provider</span> و <span className="ltr">x-arshiarouter-model</span> مدل نهایی انتخاب‌شده را نشان می‌دهد.
      </p>
      <pre className="ltr overflow-x-auto rounded-lg bg-panel2 p-3 text-[11.5px] leading-5">{`curl $BASE_URL/v1/chat/completions \\
  -H "Authorization: Bearer ar-..." -H "Content-Type: application/json" \\
  -d '{"model":"<combo-name>","messages":[{"role":"user","content":"Hi"}],"stream":true}'`}</pre>
    </Card>
  );
}

function ComboModal({ combo, onClose, onSaved }: { combo: Combo | null; onClose: () => void; onSaved: () => void }) {
  const models = useApi<any[]>('/api/admin/models');
  const aliases = useApi<any[]>('/api/admin/aliases');
  const toast = useToast();
  const [name, setName] = useState(combo?.name ?? '');
  const [description, setDescription] = useState(combo?.description ?? '');
  const [list, setList] = useState<string[]>(combo?.models ?? []);
  const [pick, setPick] = useState('');
  const [retries, setRetries] = useState<number | null>(combo?.retries ?? null);
  const [timeoutMs, setTimeoutMs] = useState<number | null>(combo?.timeoutMs || null);
  const [failover, setFailover] = useState<Combo['failover']>(combo?.failover ?? 'default');
  const [enabled, setEnabled] = useState(combo?.enabled ?? true);
  const [busy, setBusy] = useState(false);

  const options = useMemo(() => {
    const ms = (models.data ?? []).filter((m) => m.enabled).map((m) => m.publicName as string);
    const as = (aliases.data ?? []).filter((a) => a.enabled).map((a) => a.name as string);
    return [...new Set([...ms, ...as])].filter((o) => !list.includes(o)).sort();
  }, [models.data, aliases.data, list]);

  const move = (i: number, d: number) => setList((l) => { const n = [...l]; const j = i + d; if (j < 0 || j >= n.length) return n; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const add = (v: string) => { const t = v.trim(); if (t && !list.includes(t)) setList((l) => [...l, t]); setPick(''); };

  const save = async () => {
    setBusy(true);
    const body = { name: name.trim(), description: description.trim() || null, models: list, retries, timeoutMs: timeoutMs ?? 0, failover, enabled };
    try {
      if (combo) await put(`/api/admin/combos/${combo.id}`, body);
      else await post('/api/admin/combos', body);
      toast(combo ? 'Combo ذخیره شد' : 'Combo ساخته شد');
      onSaved();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open wide onClose={onClose} title={combo ? `ویرایش ${combo.name}` : 'Combo جدید'} footer={<><Button variant="primary" loading={busy} disabled={!name.trim() || !list.length} onClick={save}>ذخیره</Button><Button variant="ghost" onClick={onClose}>انصراف</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="نام Combo" hint="همان چیزی که کلاینت در فیلد model می‌فرستد (حروف انگلیسی، عدد، . _ - :)">
            <Input className="ltr" value={name} onChange={(e) => setName(e.target.value)} placeholder="smart-coding" maxLength={120} />
          </Field>
          <Field label="توضیح (اختیاری)"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
        </div>
        <Field label="مدل‌ها به ترتیب اولویت" hint="اولی مدل اصلی است؛ بقیه به همین ترتیب جایگزین می‌شوند. فقط مدل‌های فعال ثبت‌شده یا Aliasها.">
          <div className="space-y-1.5">
            {list.map((t, i) => (
              <div key={t} className="flex items-center gap-1.5 rounded-lg border border-line bg-panel2/60 px-2 py-1">
                <span className={cx('num flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold', i === 0 ? 'bg-accent text-white' : 'bg-line text-muted')}>{fa(i + 1)}</span>
                <span className="ltr min-w-0 flex-1 truncate text-xs">{t}</span>
                <IconButton icon="up" label="بالاتر" disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon="down" label="پایین‌تر" disabled={i === list.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon="close" label="حذف" className="hover:text-bad" onClick={() => setList((l) => l.filter((x) => x !== t))} />
              </div>
            ))}
            {!list.length && <div className="rounded-lg border border-dashed border-line p-3 text-center text-xs text-muted">هنوز مدلی اضافه نشده</div>}
            <div className="flex gap-2 pt-1">
              <Select value={pick} onChange={(e) => add(e.target.value)} aria-label="افزودن مدل">
                <option value="">+ افزودن مدل یا Alias…</option>
                {options.map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            </div>
          </div>
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Retry روی هر مدل" hint="خالی = پیش‌فرض Router"><NumberInput value={retries} onChange={setRetries} min={0} max={5} placeholder="پیش‌فرض" /></Field>
          <Field label="Timeout هر تلاش (ms)" hint="تا دریافت هدر پاسخ؛ خالی = پیش‌فرض"><NumberInput value={timeoutMs} onChange={setTimeoutMs} min={0} max={900000} placeholder="پیش‌فرض" /></Field>
          <Field label="سیاست خطا / Failover">
            <Select value={failover} onChange={(e) => setFailover(e.target.value as Combo['failover'])}>
              {Object.entries(FAILOVER).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
        </div>
        <div className="rounded-lg bg-panel2 p-3 text-[11.5px] leading-6 text-muted">{FAILOVER[failover].desc} بعد از ارسال اولین بایت Stream به کلاینت، تغییر مدل ممکن نیست.</div>
        <Toggle checked={enabled} onChange={setEnabled} label="فعال" />
      </div>
    </Modal>
  );
}

function TestModal({ combo, onClose }: { combo: Combo; onClose: () => void }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<any>(null);
  const run = async () => {
    setBusy(true);
    try {
      setR(await post(`/api/admin/combos/${combo.id}/test`, prompt.trim() ? { prompt: prompt.trim() } : {}));
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open wide onClose={onClose} title={`تست Combo — ${combo.name}`} footer={<><Button variant="primary" icon="play" loading={busy} onClick={run}>اجرا</Button><Button variant="ghost" onClick={onClose}>بستن</Button></>}>
      <div className="space-y-3">
        <p className="text-xs text-muted">یک درخواست واقعی از همان مسیر <span className="ltr">/v1/chat/completions</span> اجرا می‌شود و در تاریخچهٔ Combo ثبت می‌شود.</p>
        <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Reply with the single word: OK" maxLength={2000} />
        {r && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={r.ok ? 'ok' : 'bad'}>{r.ok ? 'موفق' : `ناموفق (${fa(r.status)})`}</Badge>
              <span className="text-xs">مدل نهایی: <b className="ltr">{r.finalModel ?? '—'}</b></span>
              <span className="text-xs text-muted">{ms(r.latencyMs)} · {fa(r.attempts)} تلاش · {fa(r.fallbacks)} Fallback</span>
            </div>
            <Trail trail={r.trail} />
            {r.output != null && <div className="ltr whitespace-pre-wrap break-words rounded-lg bg-panel2 p-3 text-xs">{r.output || '(خالی)'}</div>}
            {r.error && <div className="ltr whitespace-pre-wrap break-words rounded-lg border border-bad/30 bg-bad/10 p-3 text-xs text-bad">{r.error}</div>}
            {r.usage && <div className="text-[11px] text-muted">توکن: {fa(r.usage.promptTokens)} ورودی / {fa(r.usage.completionTokens)} خروجی</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Trail({ trail }: { trail: any[] }) {
  if (!trail?.length) return null;
  return (
    <ol className="space-y-1">
      {trail.map((t, i) => (
        <li key={i} className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <span className="num text-muted">{fa(i + 1)}.</span>
          <span className="ltr">{t.provider}/{t.model}</span>
          {t.key && <span className="text-muted">[{t.key}]</span>}
          <Badge tone={t.kind === 'ok' ? 'ok' : t.kind === 'client' ? 'warn' : 'bad'}>{t.kind === 'ok' ? 'OK' : `${t.kind} ${t.status}`}</Badge>
          <span className="text-muted">{ms(t.ms)}</span>
          {t.error && <span className="ltr max-w-full truncate text-bad">{t.error}</span>}
        </li>
      ))}
    </ol>
  );
}

function History({ combos, comboId, setComboId }: { combos: Combo[]; comboId: string; setComboId: (v: string) => void }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const params = new URLSearchParams({ page: String(page), pageSize: '20' });
  if (comboId) params.set('comboId', comboId);
  if (status) params.set('status', status);
  if (source) params.set('source', source);
  const { data, error, loading, reload } = useApi<any>(`/api/admin/combo-runs?${params}`, { interval: 10_000 });
  const name = (id: number) => combos.find((c) => c.id === id)?.name ?? `#${id}`;
  return (
    <div id="combo-history">
      <Card title="تاریخچهٔ اجرای Comboها" className="mt-4" bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Select className="w-auto" value={comboId} onChange={(e) => { setComboId(e.target.value); setPage(1); }} aria-label="فیلتر Combo">
            <option value="">همهٔ Comboها</option>
            {combos.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select className="w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="فیلتر نتیجه">
            <option value="">همهٔ نتایج</option>
            <option value="success">موفق</option>
            <option value="failed">ناموفق</option>
          </Select>
          <Select className="w-auto" value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} aria-label="فیلتر منبع">
            <option value="">API و تست</option>
            <option value="api">فقط API</option>
            <option value="test">فقط تست پنل</option>
          </Select>
          <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>به‌روزرسانی</Button>
        </div>
        <ErrorBanner error={error} onRetry={reload} />
        {loading && !data ? (
          <Loading />
        ) : !data?.items.length ? (
          <EmptyState icon="combo" title="اجرایی ثبت نشده" desc="هر درخواست API یا تست پنل که به یک Combo برسد اینجا ثبت می‌شود." />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr><th>زمان</th><th>Combo</th><th>منبع</th><th>نتیجه</th><th>مدل نهایی</th><th>تلاش / Fallback</th><th>زمان پاسخ</th><th>توکن</th></tr>
              </thead>
              <tbody>
                {data.items.map((r: any) => (
                  <Fragment key={r.id}>
                    <tr className="cursor-pointer hover:bg-panel2/60" onClick={() => setOpen(open === r.id ? null : r.id)}>
                      <td className="whitespace-nowrap text-xs">{dateTime(r.ts)}</td>
                      <td className="ltr text-[13px] font-medium">{name(r.comboId)}</td>
                      <td><Badge>{r.source === 'api' ? (r.stream ? 'API · Stream' : 'API') : 'تست'}</Badge></td>
                      <td><Badge tone={r.success ? 'ok' : 'bad'}>{r.success ? 'موفق' : `ناموفق ${r.statusCode}`}</Badge></td>
                      <td className="ltr max-w-[200px] truncate text-xs">{r.finalModel ?? '—'}</td>
                      <td className="num text-xs">{fa(r.attempts)} / {fa(r.fallbacks)}</td>
                      <td className="num">{ms(r.latencyMs)}</td>
                      <td className="num text-xs">{fa(r.promptTokens + r.completionTokens)}</td>
                    </tr>
                    {open === r.id && (
                      <tr>
                        <td colSpan={8} className="bg-panel2/40">
                          <Trail trail={r.trail} />
                          {r.error && <div className="ltr mt-2 break-words text-xs text-bad">{r.error}</div>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > data.pageSize && (
          <div className="border-t border-line p-3">
            <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </div>
        )}
      </Card>
    </div>
  );
}
