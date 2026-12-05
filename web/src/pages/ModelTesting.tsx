import { useMemo, useState } from 'react';
import { useApi, useDebounced } from '../lib/hooks';
import { del, post } from '../lib/api';
import { dateTime, fa, ms } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Loading, Modal, NumberInput, PageHeader, Pagination, SearchInput, Select, Textarea, useConfirm, useToast, cx } from '../components/ui';
import { MODE_LABEL, TestResultView, TestStatusBadge, resultLabel, resultTone, type ModelTest } from '../components/TestResult';

interface ModelRow {
  id: number;
  providerId: number;
  providerName: string;
  upstreamId: string;
  publicName: string;
  category: string;
  enabled: boolean;
  testStatus: string | null;
  testAt: number | null;
  testLatencyMs: number | null;
}

export function ModelTestingPage() {
  const models = useApi<ModelRow[]>('/api/admin/models');
  const providers = useApi<any[]>('/api/admin/providers');
  const toast = useToast();
  const [q, setQ] = useState('');
  const [prov, setProv] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mode, setMode] = useState<'' | 'chat' | 'stream' | 'embeddings'>('');
  const [prompt, setPrompt] = useState('');
  const [maxTokens, setMaxTokens] = useState<number | null>(16);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<ModelTest[] | null>(null);
  const [detail, setDetail] = useState<ModelTest | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (models.data ?? []).filter((m) => (!s || m.publicName.toLowerCase().includes(s)) && (!prov || String(m.providerId) === prov));
  }, [models.data, q, prov]);

  const run = async (ids: number[]) => {
    if (!ids.length) return;
    setBusy(true);
    const opts: Record<string, unknown> = {};
    if (mode) opts.mode = mode;
    if (prompt.trim()) opts.prompt = prompt.trim();
    if (maxTokens) opts.maxTokens = maxTokens;
    try {
      if (ids.length === 1) {
        const r = await post<ModelTest>(`/api/admin/models/${ids[0]}/test`, opts);
        setLast([r]);
        setDetail(r);
      } else {
        const r = await post<{ batchId: string; results: ModelTest[] }>('/api/admin/model-tests/batch', { ...opts, modelIds: ids, onlyEnabled: false });
        setLast(r.results);
        const ok = r.results.filter((x) => x.success && x.valid).length;
        toast(`${fa(ok)} از ${fa(r.results.length)} مدل پاسخ معتبر دادند`, ok === r.results.length ? 'ok' : 'bad');
      }
      models.reload();
      setHistoryKey((k) => k + 1);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <>
      <PageHeader
        eyebrow="Model testing"
        title="تست مدل‌ها"
        desc="هر تست یک درخواست واقعی مستقیماً به Provider همان مدل می‌فرستد (بدون Fallback)، پاسخ را اعتبارسنجی می‌کند و زمان پاسخ، وضعیت HTTP، خطای API، مصرف توکن و مدل پاسخ‌دهنده را ثبت می‌کند."
        actions={
          <Button variant="primary" icon="play" loading={busy} disabled={!selected.size} onClick={() => run([...selected])}>
            تست {selected.size ? `${fa(selected.size)} مدل` : 'مدل‌های انتخاب‌شده'}
          </Button>
        }
      />
      <ErrorBanner error={models.error} onRetry={models.reload} />
      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="انتخاب مدل" className="lg:col-span-3" bodyClass="p-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
            <SearchInput value={q} onChange={setQ} placeholder="جست‌وجوی مدل…" />
            <Select className="w-auto" value={prov} onChange={(e) => setProv(e.target.value)} aria-label="فیلتر Provider">
              <option value="">همهٔ Providerها</option>
              {providers.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            {selected.size > 0 && <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>لغو انتخاب ({fa(selected.size)})</Button>}
          </div>
          {models.loading && !models.data ? (
            <Loading />
          ) : !rows.length ? (
            <EmptyState icon="models" title={models.data?.length ? 'نتیجه‌ای یافت نشد' : 'مدلی ثبت نشده است'} desc={models.data?.length ? undefined : 'ابتدا یک Provider اضافه کنید و مدل‌هایش را دریافت کنید.'} />
          ) : (
            <div className="max-h-[440px] overflow-y-auto">
              <label className="flex items-center gap-3 border-b border-line px-3 py-2 text-xs text-muted">
                <input type="checkbox" aria-label="انتخاب همه" checked={allChecked} onChange={(e) => setSelected(e.target.checked ? new Set(rows.slice(0, 200).map((r) => r.id)) : new Set())} />
                انتخاب همه ({fa(rows.length)})
              </label>
              <ul className="divide-y divide-line/60">
                {rows.map((m) => (
                  <li key={m.id} className={cx('flex items-center gap-3 px-3 py-2.5', !m.enabled && 'opacity-60')}>
                    <input type="checkbox" aria-label={`انتخاب ${m.publicName}`} checked={selected.has(m.id)} onChange={(e) => { const s = new Set(selected); e.target.checked ? s.add(m.id) : s.delete(m.id); setSelected(s); }} />
                    <div className="min-w-0 flex-1">
                      <div className="ltr truncate text-right text-[13px] font-medium" title={m.publicName}>{m.publicName}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <TestStatusBadge status={m.testStatus} />
                        {m.testLatencyMs != null && <span className="num text-[10.5px] text-muted">{ms(m.testLatencyMs)}</span>}
                        {m.category !== 'chat' && <Badge>{m.category}</Badge>}
                      </div>
                    </div>
                    <Button size="sm" icon="play" disabled={busy} onClick={() => run([m.id])}>تست</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        <Card title="تنظیمات تست" className="lg:col-span-2">
          <div className="space-y-4">
            <Field label="نوع درخواست" hint="خودکار: Embedding برای مدل‌های embedding و چت برای بقیه. Stream پاسخ SSE را هم بررسی می‌کند.">
              <Select value={mode} onChange={(e) => setMode(e.target.value as any)}>
                <option value="">خودکار</option>
                <option value="chat">چت (غیر Stream)</option>
                <option value="stream">چت Stream (SSE)</option>
                <option value="embeddings">Embedding</option>
              </Select>
            </Field>
            <Field label="متن آزمایشی" hint="خالی = «Reply with the single word: OK»">
              <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} placeholder="Reply with the single word: OK" />
            </Field>
            <Field label="حداکثر توکن خروجی"><NumberInput value={maxTokens} onChange={setMaxTokens} min={1} max={4096} /></Field>
            <div className="rounded-lg border border-warn/30 bg-warn/10 p-3 text-[11.5px] leading-6 text-warn">
              تست‌ها درخواست واقعی هستند و ممکن است از اعتبار حساب Provider شما مصرف کنند. تست گروهی حداکثر ۲۰۰ مدل و هم‌زمان ۳ درخواست اجرا می‌کند.
            </div>
          </div>
        </Card>
      </div>

      {last && last.length > 1 && (
        <Card title={`نتیجهٔ آخرین تست گروهی (${fa(last.filter((r) => r.success && r.valid).length)}/${fa(last.length)} موفق)`} className="mt-4" bodyClass="p-0">
          <ResultsTable items={last} onOpen={setDetail} />
        </Card>
      )}

      <History key={historyKey} providers={providers.data ?? []} onOpen={setDetail} />

      {detail && (
        <Modal open onClose={() => setDetail(null)} title="جزئیات تست مدل" wide>
          <TestResultView r={detail} />
        </Modal>
      )}
    </>
  );
}

function ResultsTable({ items, onOpen }: { items: ModelTest[]; onOpen: (r: ModelTest) => void }) {
  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr><th>زمان</th><th>مدل</th><th>نوع</th><th>نتیجه</th><th>HTTP</th><th>تأخیر</th><th>توکن</th><th>مدل پاسخ‌دهنده</th><th></th></tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-panel2/60" onClick={() => onOpen(r)}>
              <td className="whitespace-nowrap text-xs">{dateTime(r.ts)}</td>
              <td className="ltr max-w-[220px] truncate text-[13px]">{r.providerName}/{r.upstreamModel}</td>
              <td><Badge>{MODE_LABEL[r.mode] ?? r.mode}</Badge></td>
              <td><Badge tone={resultTone(r)}>{resultLabel(r)}</Badge></td>
              <td className="num ltr">{r.httpStatus ?? '—'}</td>
              <td className="num">{ms(r.latencyMs)}</td>
              <td className="num text-xs">{r.promptTokens != null || r.completionTokens != null ? `${fa(r.promptTokens ?? 0)} / ${fa(r.completionTokens ?? 0)}` : '—'}</td>
              <td className="ltr max-w-[160px] truncate text-xs">{r.responseModel ?? '—'}</td>
              <td className="max-w-[220px] truncate text-xs text-bad">{r.error ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function History({ providers, onOpen }: { providers: any[]; onOpen: (r: ModelTest) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [prov, setProv] = useState('');
  const [search, setSearch] = useState('');
  const ds = useDebounced(search);
  const params = new URLSearchParams({ page: String(page), pageSize: '20' });
  if (status) params.set('status', status);
  if (prov) params.set('providerId', prov);
  if (ds) params.set('search', ds);
  const { data, error, loading, reload } = useApi<any>(`/api/admin/model-tests?${params}`, { interval: 15_000 });
  return (
    <Card
      title="تاریخچهٔ تست‌ها"
      className="mt-4"
      bodyClass="p-0"
      action={
        <Button size="sm" variant="ghost" icon="trash" onClick={async () => {
          if (await confirm({ title: 'پاک کردن تاریخچه', message: 'همهٔ نتایج تست مدل‌ها حذف شوند؟ (وضعیت دسترسی مدل‌ها باقی می‌ماند)', confirmText: 'پاک کن', danger: true })) {
            try { const r = await del('/api/admin/model-tests'); toast(`${fa(r.deleted)} رکورد حذف شد`); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
          }
        }}>پاک کردن</Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="جست‌وجوی مدل یا Provider…" />
        <Select className="w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="فیلتر نتیجه">
          <option value="">همهٔ نتایج</option>
          <option value="ok">موفق</option>
          <option value="failed">ناموفق / نامعتبر</option>
        </Select>
        <Select className="w-auto" value={prov} onChange={(e) => { setProv(e.target.value); setPage(1); }} aria-label="فیلتر Provider">
          <option value="">همهٔ Providerها</option>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        {data?.summary && (
          <span className="mr-auto text-[11px] text-muted">
            {fa(data.summary.ok)} موفق از {fa(data.summary.total)} · میانگین {ms(data.summary.avgLatencyMs)}
          </span>
        )}
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : !data?.items.length ? <EmptyState icon="flask" title="هنوز تستی ثبت نشده" desc="یک یا چند مدل را انتخاب و تست کنید." /> : <ResultsTable items={data.items} onOpen={onOpen} />}
      {data && data.total > data.pageSize && (
        <div className="border-t border-line p-3">
          <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </div>
      )}
    </Card>
  );
}
