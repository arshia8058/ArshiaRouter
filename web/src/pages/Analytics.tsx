import { useState } from 'react';
import { useApi } from '../lib/hooks';
import { compact, dayOnly, fa, ms, pct, timeOnly, usd } from '../lib/format';
import { Card, EmptyState, ErrorBanner, Loading, PageHeader, Select, StatCard, Tabs } from '../components/ui';
import { AreaChart, BarList } from '../components/charts';

type Range = '1h' | '24h' | '7d' | '30d';

export function AnalyticsPage() {
  const [range, setRange] = useState<Range>('24h');
  const [keyId, setKeyId] = useState('');
  const keys = useApi<any[]>('/api/admin/api-keys');
  const { data, error, loading, reload } = useApi<any>(`/api/admin/analytics?range=${range}${keyId ? `&apiKeyId=${keyId}` : ''}`, { interval: 30_000 });
  const xLabel = (t: number) => (range === '7d' || range === '30d' ? dayOnly(t) : timeOnly(t));
  const t = data?.totals ?? {};
  return (
    <>
      <PageHeader
        eyebrow="Usage analytics"
        title="مصرف و آمار"
        desc="فقط از درخواست‌های واقعی: مصرف توکن، هزینهٔ تخمینی و عملکرد Providerها، مدل‌ها، Comboها و کلیدها."
        actions={<>
          <Select className="w-auto" value={keyId} onChange={(e) => setKeyId(e.target.value)} aria-label="فیلتر کلید API">
            <option value="">همهٔ کلیدها</option>
            {keys.data?.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </Select>
          <Tabs value={range} onChange={setRange} items={[{ value: '1h', label: '۱ ساعت' }, { value: '24h', label: '۲۴ ساعت' }, { value: '7d', label: '۷ روز' }, { value: '30d', label: '۳۰ روز' }]} />
        </>}
      />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard label="درخواست‌ها" value={compact(t.requests)} hint={`موفقیت ${pct(t.success, t.requests)}`} />
            <StatCard label="توکن ورودی" value={compact(t.promptTokens)} />
            <StatCard label="توکن خروجی" value={compact(t.completionTokens)} />
            <StatCard label="هزینهٔ تخمینی" value={<span className="ltr">{usd(t.cost)}</span>} hint="بر اساس قیمت‌های ثبت‌شده" tone="accent" />
            <StatCard label="میانگین پاسخ" value={ms(t.avgLatency)} hint={`Retry ${fa(t.retries)} · Fallback ${fa(t.fallbacks)}`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="درخواست‌ها">
              <AreaChart data={data.series} xLabel={xLabel} series={[{ key: 'success', label: 'موفق', color: 'rgb(var(--accent))' }, { key: 'failed', label: 'ناموفق', color: 'rgb(var(--bad))' }]} />
            </Card>
            <Card title="مصرف توکن">
              <AreaChart data={data.series} xLabel={xLabel} series={[{ key: 'promptTokens', label: 'ورودی', color: 'rgb(var(--accent2))' }, { key: 'completionTokens', label: 'خروجی', color: 'rgb(var(--accent))' }]} />
            </Card>
            <Card title="میانگین زمان پاسخ (ms)">
              <AreaChart data={data.series} xLabel={xLabel} series={[{ key: 'avgLatency', label: 'زمان پاسخ', color: 'rgb(var(--warn))' }]} />
            </Card>
            <Card title="مدل‌ها (تعداد درخواست)">
              <BarList items={data.models.map((m: any) => ({ label: m.model ?? '—', value: m.requests, sub: `${compact((m.promptTokens ?? 0) + (m.completionTokens ?? 0))} توکن` }))} />
            </Card>
          </div>
          <Card title="عملکرد Providerها" bodyClass="p-0">
            {!data.providers.length ? (
              <EmptyState icon="analytics" title="در این بازه داده‌ای نیست" />
            ) : (
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Provider</th><th>درخواست</th><th>موفقیت</th><th>میانگین پاسخ</th><th>TTFB</th><th>توکن ورودی</th><th>توکن خروجی</th><th>Retry</th><th>هزینه</th></tr></thead>
                  <tbody>
                    {data.providers.map((p: any) => (
                      <tr key={p.providerId}>
                        <td className="ltr font-medium">{p.name}</td>
                        <td className="num">{fa(p.requests)}</td>
                        <td className="num">{pct(p.success, p.requests)}</td>
                        <td className="num">{ms(p.avgLatency)}</td>
                        <td className="num">{ms(p.avgTtfb)}</td>
                        <td className="num">{compact(p.promptTokens)}</td>
                        <td className="num">{compact(p.completionTokens)}</td>
                        <td className="num">{fa(p.retries)}</td>
                        <td className="num ltr text-left">{usd(p.cost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="مدل‌ها" bodyClass="p-0">
              {!data.models.length ? <EmptyState icon="models" title="داده‌ای نیست" /> : (
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>مدل</th><th>درخواست</th><th>موفقیت</th><th>پاسخ</th><th>هزینه</th></tr></thead>
                    <tbody>{data.models.map((m: any) => (<tr key={m.model}><td className="ltr text-xs">{m.model}</td><td className="num">{fa(m.requests)}</td><td className="num">{pct(m.success, m.requests)}</td><td className="num">{ms(m.avgLatency)}</td><td className="num ltr text-left">{usd(m.cost)}</td></tr>))}</tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="Combo Models" bodyClass="p-0">
              {!data.combos?.length ? <EmptyState icon="combo" title="درخواستی به Comboها نرسیده" /> : (
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>Combo</th><th>درخواست</th><th>موفقیت</th><th>Fallback</th><th>پاسخ</th><th>توکن</th></tr></thead>
                    <tbody>{data.combos.map((c: any, i: number) => (<tr key={i}><td className="ltr text-xs">{c.name}</td><td className="num">{fa(c.requests)}</td><td className="num">{pct(c.success, c.requests)}</td><td className="num">{fa(c.fallbacks)}</td><td className="num">{ms(c.avgLatency)}</td><td className="num">{compact(c.tokens)}</td></tr>))}</tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="کلیدهای API" bodyClass="p-0">
              {!data.apiKeys.length ? <EmptyState icon="keys" title="داده‌ای نیست" /> : (
                <div className="table-wrap">
                  <table className="tbl">
                    <thead><tr><th>کلید</th><th>درخواست</th><th>موفقیت</th><th>توکن</th><th>هزینه</th></tr></thead>
                    <tbody>{data.apiKeys.map((k: any, i: number) => (<tr key={i}><td>{k.name}</td><td className="num">{fa(k.requests)}</td><td className="num">{pct(k.success, k.requests)}</td><td className="num">{compact(k.tokens)}</td><td className="num ltr text-left">{usd(k.cost)}</td></tr>))}</tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </>
  );
}
