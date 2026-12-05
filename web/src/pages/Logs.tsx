import { useState } from 'react';
import { useApi, useDebounced } from '../lib/hooks';
import { del } from '../lib/api';
import { dateTime, fa } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, HeaderExtra, Loading, PageHeader, Pagination, SearchInput, Select, Tabs, useConfirm, useToast } from '../components/ui';
import { RequestsPage } from './Requests';

const LEVEL: Record<string, { label: string; tone: 'default' | 'blue' | 'warn' | 'bad' }> = {
  debug: { label: 'Debug', tone: 'default' },
  info: { label: 'اطلاع', tone: 'blue' },
  warn: { label: 'هشدار', tone: 'warn' },
  error: { label: 'خطا', tone: 'bad' }
};

export function LogsPage() {
  const [tab, setTab] = useState<'requests' | 'events'>(() => (window.location.hash.includes('events') ? 'events' : 'requests'));
  return (
    <HeaderExtra.Provider value={<Tabs value={tab} onChange={setTab} items={[{ value: 'requests', label: 'درخواست‌های API' }, { value: 'events', label: 'رخدادهای سیستم' }]} />}>
      {tab === 'requests' ? <RequestsPage /> : <EventsPage />}
    </HeaderExtra.Provider>
  );
}

function EventsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [level, setLevel] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const ds = useDebounced(search);
  const [open, setOpen] = useState<number | null>(null);
  const params = new URLSearchParams({ page: String(page), pageSize: '50' });
  if (level) params.set('level', level);
  if (category) params.set('category', category);
  if (ds) params.set('search', ds);
  const { data, error, loading, reload } = useApi<any>(`/api/admin/events?${params}`, { interval: 10_000 });

  return (
    <>
      <PageHeader
        eyebrow="System events"
        title="رخدادهای سیستم"
        desc="رخدادهای سیستم: خطاهای Provider، تغییر وضعیت Circuit Breaker، ورود مدیر، تغییر تنظیمات و بررسی سلامت. اطلاعات محرمانه پیش از ذخیره حذف می‌شوند."
        actions={
          <>
            <Button size="sm" icon="refresh" onClick={reload}>به‌روزرسانی</Button>
            <Button size="sm" icon="trash" variant="danger" onClick={async () => {
              if (await confirm({ title: 'پاک کردن گزارش‌ها', message: 'همهٔ رخدادهای سیستم حذف شوند؟', confirmText: 'پاک کن', danger: true })) {
                try { const r = await del('/api/admin/events'); toast(`${fa(r.deleted)} رخداد حذف شد`); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
              }
            }}>پاک کردن</Button>
          </>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      <Card bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="جست‌وجو در پیام‌ها…" />
          <Select className="w-auto" value={level} onChange={(e) => { setLevel(e.target.value); setPage(1); }} aria-label="سطح">
            <option value="">همهٔ سطوح</option>
            {Object.entries(LEVEL).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <Select className="w-auto" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} aria-label="دسته">
            <option value="">همهٔ دسته‌ها</option>
            {data?.categories?.map((c: string) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !data?.items?.length ? (
          <EmptyState icon="logs" title="رخدادی یافت نشد" />
        ) : (
          <>
            <ul className="divide-y divide-line/70">
              {data.items.map((e: any) => (
                <li key={e.id} className="px-4 py-2.5">
                  <button type="button" className="flex w-full flex-wrap items-start gap-2 text-right" onClick={() => setOpen(open === e.id ? null : e.id)} disabled={!e.meta}>
                    <Badge tone={LEVEL[e.level]?.tone ?? 'default'}>{LEVEL[e.level]?.label ?? e.level}</Badge>
                    <code className="ltr rounded bg-panel2 px-1.5 text-[11px] text-muted">{e.category}</code>
                    <span className="ltr min-w-0 flex-1 break-words text-left text-xs">{e.message}</span>
                    <span className="whitespace-nowrap text-[11px] text-muted">{dateTime(e.ts)}</span>
                  </button>
                  {open === e.id && e.meta && <pre className="ltr mt-2 overflow-x-auto rounded-lg bg-panel2 p-2 text-[11px]">{JSON.stringify(e.meta, null, 2)}</pre>}
                </li>
              ))}
            </ul>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
