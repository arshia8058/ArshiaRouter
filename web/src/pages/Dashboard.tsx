import { useApi } from '../lib/hooks';
import { Badge, Card, EmptyState, ErrorBanner, Loading, PageHeader, StatCard, StatusDot, Button } from '../components/ui';
import { AreaChart, BarList, Ring } from '../components/charts';
import { ago, compact, duration, fa, ms, pct, timeOnly, usd } from '../lib/format';

export const STATUS_LABEL: Record<string, { label: string; tone: 'ok' | 'bad' | 'warn' | 'default' }> = {
  healthy: { label: 'سالم', tone: 'ok' },
  degraded: { label: 'ناپایدار', tone: 'warn' },
  down: { label: 'از دسترس خارج', tone: 'bad' },
  disabled: { label: 'غیرفعال', tone: 'default' },
  no_keys: { label: 'بدون کلید', tone: 'warn' },
  no_providers: { label: 'بدون Provider', tone: 'warn' }
};

export function DashboardPage({ navigate }: { navigate: (r: string) => void }) {
  const { data, error, loading, reload } = useApi<any>('/api/admin/overview', { interval: 15_000 });
  if (loading && !data) return <Loading />;
  const d = data;
  const t = d?.totals24h ?? {};
  const rs = STATUS_LABEL[d?.routerStatus] ?? STATUS_LABEL.healthy;
  return (
    <>
      <PageHeader
        eyebrow="Your router, at a glance"
        title="داشبورد"
        desc="نمای کلی وضعیت Router، مصرف و سلامت Providerها در ۲۴ ساعت گذشته."
        actions={
          <Button icon="refresh" size="sm" onClick={reload}>
            به‌روزرسانی
          </Button>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      {d && (
        <div className="space-y-4">
          {d.providers.total === 0 && (
            <Card>
              <EmptyState
                icon="providers"
                title="هنوز Providerی اضافه نشده است"
                desc="برای شروع، یک Provider سازگار با OpenAI (یا Anthropic) اضافه کنید، مدل‌ها را دریافت کنید و یک کلید API بسازید."
                action={
                  <Button variant="primary" icon="plus" onClick={() => navigate('providers')}>
                    افزودن Provider
                  </Button>
                }
              />
            </Card>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="درخواست‌ها (۲۴ ساعت)" value={compact(t.requests)} hint={`کل: ${compact(d.totalsAll.requests)}`} icon="requests" />
            <StatCard label="موفق / ناموفق" value={<span><span className="text-ok">{compact(t.success)}</span><span className="mx-1 text-muted">/</span><span className="text-bad">{compact(t.failed)}</span></span>} hint={`نرخ موفقیت: ${pct(t.success, t.requests)}`} icon="check" />
            <StatCard label="مصرف توکن (۲۴ ساعت)" value={compact((t.promptTokens ?? 0) + (t.completionTokens ?? 0))} hint={`ورودی ${compact(t.promptTokens)} · خروجی ${compact(t.completionTokens)}`} icon="bolt" />
            <StatCard label="میانگین زمان پاسخ" value={ms(t.avgLatency)} hint={`اولین بایت: ${ms(t.avgTtfb)}`} icon="router" />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="فعالیت ۲۴ ساعت اخیر" className="lg:col-span-2">
              <AreaChart
                data={d.series}
                xLabel={timeOnly}
                series={[
                  { key: 'success', label: 'موفق', color: 'rgb(var(--accent))' },
                  { key: 'failed', label: 'ناموفق', color: 'rgb(var(--bad))' }
                ]}
              />
            </Card>
            <Card title="سلامت Router" action={<Badge tone={rs.tone}>{rs.label}</Badge>}>
              <div className="flex items-center gap-4">
                <Ring value={d.providers.enabled ? d.providers.healthy / d.providers.enabled : 0} label="Provider سالم" tone={rs.tone === 'bad' ? 'rgb(var(--bad))' : rs.tone === 'warn' ? 'rgb(var(--warn))' : 'rgb(var(--accent))'} />
                <dl className="flex-1 space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-muted">Providerها</dt><dd className="num">{fa(d.providers.healthy)} از {fa(d.providers.enabled)} فعال</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">مدل‌ها</dt><dd className="num">{fa(d.models.enabled)} / {fa(d.models.total)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">Aliasها</dt><dd className="num">{fa(d.models.aliases)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">کلیدهای فعال</dt><dd className="num">{fa(d.apiKeys.active)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">درخواست جاری</dt><dd className="num">{fa(d.inflight)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">مدت اجرا</dt><dd>{duration(d.uptimeSec)}</dd></div>
                </dl>
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="وضعیت Providerها" action={<Button size="sm" variant="ghost" onClick={() => navigate('providers')}>مدیریت</Button>}>
              {d.providers.list.length ? (
                <ul className="space-y-2">
                  {d.providers.list.map((p: any) => {
                    const s = STATUS_LABEL[p.status] ?? STATUS_LABEL.healthy;
                    return (
                      <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg bg-panel2 px-3 py-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <StatusDot tone={s.tone === 'default' ? 'muted' : s.tone} />
                          <span className="ltr truncate text-sm font-medium">{p.name}</span>
                        </span>
                        <span className="flex items-center gap-2 text-[11px] text-muted">
                          {fa(p.keys)} کلید · {fa(p.models)} مدل
                          <Badge tone={s.tone}>{s.label}</Badge>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="py-6 text-center text-sm text-muted">Providerی وجود ندارد</div>
              )}
            </Card>
            <Card title="پرمصرف‌ترین مدل‌ها">
              <BarList items={d.topModels.map((m: any) => ({ label: m.model ?? '—', value: m.requests, sub: `${compact((m.promptTokens ?? 0) + (m.completionTokens ?? 0))} توکن` }))} />
            </Card>
            <Card title="خطاهای اخیر" action={<Button size="sm" variant="ghost" onClick={() => navigate('requests')}>همه</Button>}>
              {d.recentErrors.length ? (
                <ul className="space-y-2">
                  {d.recentErrors.map((e: any) => (
                    <li key={e.id} className="rounded-lg bg-panel2 px-3 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="ltr truncate font-medium">{e.model}</span>
                        <Badge tone="bad">{fa(e.status)}</Badge>
                      </div>
                      <div className="ltr mt-1 truncate text-muted" title={e.error}>{e.error}</div>
                      <div className="mt-0.5 text-[10px] text-muted">{e.provider} · {ago(e.ts)}</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="py-6 text-center text-sm text-muted">خطایی ثبت نشده است</div>
              )}
            </Card>
          </div>
          <div className="text-left text-[11px] text-muted">هزینهٔ تخمینی ۲۴ ساعت: <span className="num">{usd(t.cost)}</span> · Retry: {fa(t.retries)} · Fallback: {fa(t.fallbacks)}</div>
        </div>
      )}
    </>
  );
}
