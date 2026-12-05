import { useState } from 'react';
import { useApi, useDebounced } from '../lib/hooks';
import { del } from '../lib/api';
import { dateTime, fa, ms, usd } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, Loading, Modal, PageHeader, Pagination, SearchInput, Select, useConfirm, useToast } from '../components/ui';

const RANGES: Record<string, number> = { '': 0, '1h': 3600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 };

export function RequestsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [providerId, setProviderId] = useState('');
  const [apiKeyId, setApiKeyId] = useState('');
  const [stream, setStream] = useState('');
  const [range, setRange] = useState('');
  const [model, setModel] = useState('');
  const dModel = useDebounced(model);
  const [detail, setDetail] = useState<any>(null);
  const providers = useApi<any[]>('/api/admin/providers');
  const keys = useApi<any[]>('/api/admin/api-keys');

  const params = new URLSearchParams({ page: String(page), pageSize: '25' });
  if (status) params.set('status', status);
  if (providerId) params.set('providerId', providerId);
  if (apiKeyId) params.set('apiKeyId', apiKeyId);
  if (stream) params.set('stream', stream);
  if (dModel) params.set('model', dModel);
  if (range) params.set('from', String(Math.floor((Date.now() - RANGES[range]) / 60000) * 60000));
  const { data, error, loading, reload } = useApi<any>(`/api/admin/requests?${params.toString()}`, { interval: 10_000 });

  const reset = (fn: () => void) => {
    fn();
    setPage(1);
  };

  return (
    <>
      <PageHeader
        eyebrow="Request history"
        title="درخواست‌ها"
        desc="تاریخچهٔ درخواست‌های API با متادیتای عملکرد. محتوای پیام‌ها ذخیره نمی‌شود."
        actions={
          <>
            <Button icon="refresh" size="sm" onClick={reload}>به‌روزرسانی</Button>
            <Button icon="trash" size="sm" variant="danger" onClick={async () => {
              if (await confirm({ title: 'پاک کردن تاریخچه', message: 'همهٔ رکوردهای درخواست حذف می‌شوند و آمار گذشته از بین می‌رود.', confirmText: 'پاک کن', danger: true })) {
                try { const r = await del('/api/admin/requests'); toast(`${fa(r.deleted)} رکورد حذف شد`); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
              }
            }}>پاک کردن</Button>
          </>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      <Card bodyClass="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchInput value={model} onChange={(v) => reset(() => setModel(v))} placeholder="جست‌وجوی مدل…" />
          <Select className="w-auto" value={status} onChange={(e) => reset(() => setStatus(e.target.value))} aria-label="وضعیت">
            <option value="">همهٔ وضعیت‌ها</option>
            <option value="success">موفق</option>
            <option value="failed">ناموفق</option>
          </Select>
          <Select className="w-auto" value={providerId} onChange={(e) => reset(() => setProviderId(e.target.value))} aria-label="Provider">
            <option value="">همهٔ Providerها</option>
            {providers.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Select className="w-auto" value={apiKeyId} onChange={(e) => reset(() => setApiKeyId(e.target.value))} aria-label="کلید API">
            <option value="">همهٔ کلیدها</option>
            {keys.data?.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </Select>
          <Select className="w-auto" value={stream} onChange={(e) => reset(() => setStream(e.target.value))} aria-label="نوع">
            <option value="">Stream و عادی</option>
            <option value="true">فقط Stream</option>
            <option value="false">فقط عادی</option>
          </Select>
          <Select className="w-auto" value={range} onChange={(e) => reset(() => setRange(e.target.value))} aria-label="بازهٔ زمانی">
            <option value="">همهٔ زمان‌ها</option>
            <option value="1h">یک ساعت اخیر</option>
            <option value="24h">۲۴ ساعت اخیر</option>
            <option value="7d">۷ روز اخیر</option>
            <option value="30d">۳۰ روز اخیر</option>
          </Select>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !data?.items?.length ? (
          <EmptyState icon="requests" title="درخواستی یافت نشد" />
        ) : (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr><th>زمان</th><th>وضعیت</th><th>مدل</th><th>Provider</th><th>توکن (ورودی/خروجی)</th><th>زمان پاسخ</th><th>Retry/Fallback</th><th>کلید</th></tr>
                </thead>
                <tbody>
                  {data.items.map((r: any) => (
                    <tr key={r.id} className="cursor-pointer hover:bg-panel2/60" onClick={() => setDetail(r)}>
                      <td className="whitespace-nowrap text-xs">{dateTime(r.ts)}</td>
                      <td><Badge tone={r.success ? 'ok' : 'bad'}>{fa(r.statusCode)}</Badge>{r.stream && <Badge className="mr-1" tone="blue">SSE</Badge>}</td>
                      <td className="max-w-[220px]"><div className="ltr truncate text-xs font-medium">{r.requestedModel}</div>{r.resolvedModel && r.resolvedModel !== r.requestedModel && <div className="ltr truncate text-[11px] text-muted">→ {r.resolvedModel}</div>}</td>
                      <td className="ltr text-xs">{r.provider ?? '—'}</td>
                      <td className="num whitespace-nowrap text-xs">{fa(r.promptTokens)} / {fa(r.completionTokens)}{r.tokensEstimated && <span className="text-muted" title="تخمینی"> ≈</span>}</td>
                      <td className="num whitespace-nowrap text-xs">{ms(r.latencyMs)}</td>
                      <td className="num text-xs">{fa(r.retries)} / {fa(r.fallbacks)}</td>
                      <td className="text-xs">{r.apiKey ?? <span className="text-muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
      {detail && (
        <Modal open onClose={() => setDetail(null)} title={`درخواست #${fa(detail.id)}`}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
            {[
              ['زمان', dateTime(detail.ts)],
              ['Endpoint', <span className="ltr">{detail.endpoint}</span>],
              ['وضعیت', <Badge tone={detail.success ? 'ok' : 'bad'}>{detail.success ? 'موفق' : 'ناموفق'} ({fa(detail.statusCode)})</Badge>],
              ['Stream', detail.stream ? 'بله' : 'خیر'],
              ['مدل درخواستی', <span className="ltr break-all">{detail.requestedModel}</span>],
              ['مدل نهایی', <span className="ltr break-all">{detail.resolvedModel ?? '—'}</span>],
              ['Provider', <span className="ltr">{detail.provider ?? '—'}</span>],
              ['کلید Provider', detail.providerKey ?? '—'],
              ['کلید API', detail.apiKey ?? '—'],
              ['IP کلاینت', <span className="ltr">{detail.clientIp ?? '—'}</span>],
              ['توکن ورودی', `${fa(detail.promptTokens)}${detail.tokensEstimated ? ' (تخمینی)' : ''}`],
              ['توکن خروجی', fa(detail.completionTokens)],
              ['زمان پاسخ کل', ms(detail.latencyMs)],
              ['زمان اولین بایت', ms(detail.ttfbMs)],
              ['Retry', fa(detail.retries)],
              ['Fallback', fa(detail.fallbacks)],
              ['هزینهٔ تخمینی', <span className="ltr">{usd(detail.cost)}</span>]
            ].map(([k, v], i) => (
              <div key={i}>
                <dt className="text-[11px] text-muted">{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          {detail.error && <div className="ltr mt-4 break-words rounded-lg border border-bad/30 bg-bad/10 p-3 text-xs text-bad">{detail.error}</div>}
        </Modal>
      )}
    </>
  );
}
