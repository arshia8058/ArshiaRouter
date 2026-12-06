import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useApi } from '../lib/hooks';
import { post, put } from '../lib/api';
import { dateTime, fa, ms } from '../lib/format';
import { Badge, Button, Card, ErrorBanner, Field, Input, Loading, NumberInput, PageHeader, Select, Toggle, useToast, IconButton, EmptyState } from '../components/ui';
import { STRATEGY_LABELS } from './Models';

const STRATEGY_DESC: Record<string, string> = {
  priority: 'همیشه ابتدا Provider/کلید با اولویت بالاتر (عدد کمتر)؛ بقیه برای Failover.',
  round_robin: 'درخواست‌ها به‌نوبت بین کاندیداهای سالم پخش می‌شوند.',
  weighted: 'انتخاب تصادفی متناسب با وزن Provider × مدل × کلید.',
  least_latency: 'کاندیدایی که میانگین تأخیر (TTFB) کمتری دارد اول امتحان می‌شود.',
  cost: 'ارزان‌ترین مدل بر اساس قیمت ثبت‌شده (مدل‌های بدون قیمت در انتها).',
  health: 'امتیاز ترکیبی نرخ موفقیت، تأخیر و بار جاری.'
};

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="text-sm">{label}</div>
        {hint && <div className="text-[11px] text-muted">{hint}</div>}
      </div>
      <div className="sm:w-44">{children}</div>
    </div>
  );
}

export function RouterPage() {
  const { data, error, loading, reload } = useApi<any>('/api/admin/router/settings');
  const state = useApi<any>('/api/admin/router/state', { interval: 5000 });
  const toast = useToast();
  const [form, setForm] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hcBusy, setHcBusy] = useState(false);

  useEffect(() => {
    if (data) setForm(data);
  }, [data]);

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));
  const dirty = form && data && JSON.stringify(form) !== JSON.stringify(data);

  const save = async () => {
    setBusy(true);
    try {
      await put('/api/admin/router/settings', form);
      toast('سیاست‌های مسیریابی ذخیره شد');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Settings · Router"
        title="تنظیمات"
        desc="Routing پیش‌فرض، Retry، Fallback، Timeout، Streaming، Circuit Breaker و پایش سلامت. تغییرات بلافاصله اعمال می‌شوند."
        actions={
          <>
            <Button icon="bolt" loading={hcBusy} onClick={async () => {
              setHcBusy(true);
              try {
                const r = await post('/api/admin/router/health-check');
                toast(r.results.length ? r.results.map((x: any) => `${x.provider}: ${fa(x.ok)}/${fa(x.total)}`).join(' · ') : 'Provider فعالی وجود ندارد');
                state.reload();
              } catch (e) {
                toast((e as Error).message, 'bad');
              } finally {
                setHcBusy(false);
              }
            }}>بررسی سلامت اکنون</Button>
            <Button variant="primary" icon="check" loading={busy} disabled={!dirty} onClick={save}>ذخیره تغییرات</Button>
          </>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      {loading || !form ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Routing پیش‌فرض، Fallback و Streaming">
              <div className="space-y-4">
                <Field label="استراتژی پیش‌فرض" hint={STRATEGY_DESC[form.strategy]}>
                  <Select value={form.strategy} onChange={(e) => set('strategy', e.target.value)}>
                    {Object.entries(STRATEGY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </Field>
                <Field label="مدل پیش‌فرض" hint="وقتی درخواست model ندارد یا «default» / «auto» می‌فرستد به این مدل، Alias یا Combo می‌رود. خالی = model الزامی است.">
                  <Input className="ltr" value={form.defaultModel ?? ''} onChange={(e) => set('defaultModel', e.target.value)} placeholder="provider/model یا نام Combo" />
                </Field>
                <Field label="مدل ناشناخته (واردشدهٔ دستی)" hint="شناسه‌ای که در هیچ Provider ثبت نشده (مثلاً مدلی که دستی در Hermes تایپ شده): «همه» = بدون تغییر به Providerهای فعال به ترتیب اولویت فرستاده می‌شود؛ «یک Provider» = فقط به Provider زیر؛ «رد» = خطای 404.">
                  <Select value={form.unknownModelRouting ?? 'all'} onChange={(e) => set('unknownModelRouting', e.target.value)}>
                    <option value="all">ارسال به همهٔ Providerها (به ترتیب)</option>
                    <option value="provider">ارسال به یک Provider</option>
                    <option value="reject">رد (404)</option>
                  </Select>
                </Field>
                {form.unknownModelRouting === 'provider' && (
                  <Field label="Provider مقصد مدل‌های ناشناخته">
                    <Input className="ltr" value={form.unknownModelProvider ?? ''} onChange={(e) => set('unknownModelProvider', e.target.value)} placeholder="نام Provider" />
                  </Field>
                )}
                <Row label="دریافت خودکار مدل‌ها" hint="وقتی Provider ساخته می‌شود، کلید می‌گیرد، آدرس/پروتکلش عوض می‌شود یا دوباره فعال می‌شود، لیست مدل‌هایش در پس‌زمینه گرفته و فعال می‌شود تا بدون «دریافت مدل‌ها» در ‎/v1/models‎ (و Hermes) دیده شود."><div className="flex justify-end"><Toggle checked={form.autoSyncModels ?? true} onChange={(v) => set('autoSyncModels', v)} /></div></Row>
                <Row label="Failover به Provider/کلید دیگر" hint="در صورت خطای موقت، محدودیت نرخ یا خطای احراز هویت"><div className="flex justify-end"><Toggle checked={form.fallbackEnabled} onChange={(v) => set('fallbackEnabled', v)} /></div></Row>
                <Row label="استفاده از مدل جایگزین (Fallback Model)" hint="زنجیرهٔ fallback تعریف‌شده روی هر مدل"><div className="flex justify-end"><Toggle checked={form.modelFallbackEnabled} onChange={(v) => set('modelFallbackEnabled', v)} /></div></Row>
                <Row label="رد کردن مدل‌های ناسازگار" hint="مثلاً درخواست دارای Tools به مدلی که Tools ندارد نرود"><div className="flex justify-end"><Toggle checked={form.skipCapabilityMismatch} onChange={(v) => set('skipCapabilityMismatch', v)} /></div></Row>
                <Row label="اجازهٔ Streaming (SSE)" hint="اگر خاموش باشد درخواست‌های stream:true با خطای 400 رد می‌شوند"><div className="flex justify-end"><Toggle checked={form.streamingEnabled ?? true} onChange={(v) => set('streamingEnabled', v)} /></div></Row>
                <Row label="درخواست usage در Stream" hint="افزودن stream_options.include_usage برای شمارش دقیق توکن"><div className="flex justify-end"><Toggle checked={form.streamUsage} onChange={(v) => set('streamUsage', v)} /></div></Row>
              </div>
            </Card>
            <Card title="Retry هوشمند">
              <div className="space-y-4">
                <Row label="حداکثر کل تلاش‌ها" hint="مجموع تلاش روی همهٔ کاندیداها"><NumberInput value={form.maxAttempts} onChange={(v) => set('maxAttempts', v ?? 1)} min={1} max={20} /></Row>
                <Row label="Retry روی همان کاندیدا" hint="فقط برای خطاهای موقت (۵xx، timeout، شبکه)"><NumberInput value={form.maxRetriesPerCandidate} onChange={(v) => set('maxRetriesPerCandidate', v ?? 0)} min={0} max={5} /></Row>
                <Row label="تأخیر پایهٔ Retry (ms)" hint="نمایی با jitter"><NumberInput value={form.retryBackoffMs} onChange={(v) => set('retryBackoffMs', v ?? 0)} min={0} /></Row>
                <Row label="حداکثر تأخیر Retry (ms)"><NumberInput value={form.retryBackoffMaxMs} onChange={(v) => set('retryBackoffMaxMs', v ?? 0)} min={0} /></Row>
              </div>
            </Card>
            <Card title="Timeout">
              <div className="space-y-4">
                <Row label="Timeout اتصال (ms)"><NumberInput value={form.connectTimeoutMs} onChange={(v) => set('connectTimeoutMs', v ?? 10000)} min={500} /></Row>
                <Row label="Timeout پاسخ (ms)" hint="تا دریافت هدر پاسخ (قابل override برای هر Provider)"><NumberInput value={form.requestTimeoutMs} onChange={(v) => set('requestTimeoutMs', v ?? 120000)} min={1000} /></Row>
                <Row label="Timeout سکوت Stream (ms)" hint="حداکثر فاصلهٔ بین دو chunk"><NumberInput value={form.streamIdleTimeoutMs} onChange={(v) => set('streamIdleTimeoutMs', v ?? 90000)} min={1000} /></Row>
              </div>
            </Card>
            <Card title="Circuit Breaker و محدودیت نرخ">
              <div className="space-y-4">
                <Row label="آستانهٔ خطای متوالی" hint="پس از این تعداد، کلید موقتاً کنار گذاشته می‌شود"><NumberInput value={form.circuitFailureThreshold} onChange={(v) => set('circuitFailureThreshold', v ?? 3)} min={1} /></Row>
                <Row label="مدت باز ماندن (ms)" hint="سپس یک درخواست آزمایشی (half-open)"><NumberInput value={form.circuitOpenMs} onChange={(v) => set('circuitOpenMs', v ?? 30000)} min={1000} /></Row>
                <Row label="سقف مدت باز ماندن (ms)" hint="با هر شکست آزمایشی دو برابر می‌شود"><NumberInput value={form.circuitMaxOpenMs} onChange={(v) => set('circuitMaxOpenMs', v ?? 600000)} min={1000} /></Row>
                <Row label="درخواست‌های آزمایشی هم‌زمان"><NumberInput value={form.circuitHalfOpenProbes} onChange={(v) => set('circuitHalfOpenProbes', v ?? 1)} min={1} max={10} /></Row>
                <Row label="استراحت پس از 429 (ms)" hint="اگر Provider هدر Retry-After نفرستد"><NumberInput value={form.rateLimitCooldownMs} onChange={(v) => set('rateLimitCooldownMs', v ?? 0)} min={0} /></Row>
                <Row label="استراحت پس از اتمام اعتبار (ms)" hint="خطای quota / 402"><NumberInput value={form.quotaCooldownMs} onChange={(v) => set('quotaCooldownMs', v ?? 0)} min={0} /></Row>
                <Row label="استراحت پس از خطای احراز هویت (ms)" hint="401 / 403"><NumberInput value={form.authCooldownMs} onChange={(v) => set('authCooldownMs', v ?? 0)} min={0} /></Row>
                <Row label="فاصلهٔ بررسی سلامت خودکار (ثانیه)" hint="۰ = غیرفعال؛ بازیابی خودکار Providerهای ناسالم"><NumberInput value={form.healthCheckIntervalSec} onChange={(v) => set('healthCheckIntervalSec', v ?? 0)} min={0} /></Row>
              </div>
            </Card>
          </div>
          <RoutePreview />
          <Card title="وضعیت زندهٔ کاندیداها" action={<span className="text-[11px] text-muted">درخواست جاری: {fa(state.data?.inflight ?? 0)}</span>} bodyClass="p-0">
            {!state.data?.items?.length ? (
              <EmptyState icon="router" title="کاندیدایی وجود ندارد" />
            ) : (
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr><th>Provider / کلید</th><th>Circuit</th><th>استراحت تا</th><th>تأخیر</th><th>TTFB</th><th>موفقیت</th><th>نمونه</th><th>امتیاز</th><th></th></tr>
                  </thead>
                  <tbody>
                    {state.data.items.map((r: any) => (
                      <tr key={`${r.providerId}-${r.keyId}`} className={!r.providerEnabled || !r.keyEnabled ? 'opacity-50' : ''}>
                        <td><span className="ltr font-medium">{r.provider}</span>{r.key && <span className="text-xs text-muted"> · {r.key}</span>}</td>
                        <td><Badge tone={r.circuit.state === 'closed' ? 'ok' : r.circuit.state === 'open' ? 'bad' : 'warn'}>{r.circuit.state === 'closed' ? 'بسته (سالم)' : r.circuit.state === 'open' ? 'باز' : 'نیمه‌باز'}</Badge>{r.circuit.failures > 0 && <span className="mr-1 text-[11px] text-muted">{fa(r.circuit.failures)} خطا</span>}</td>
                        <td className="text-xs">{r.cooldownUntil ? dateTime(r.cooldownUntil) : r.circuit.openUntil ? dateTime(r.circuit.openUntil) : '—'}</td>
                        <td className="num">{ms(r.latencyMs)}</td>
                        <td className="num">{ms(r.ttfbMs)}</td>
                        <td className="num">{fa(r.successRate)}٪</td>
                        <td className="num">{fa(r.samples)}</td>
                        <td className="num ltr">{r.score}</td>
                        <td>{r.keyId && (r.circuit.state !== 'closed' || r.cooldownUntil) && <IconButton icon="refresh" label="بازنشانی" onClick={async () => { await post(`/api/admin/keys/${r.keyId}/reset`); state.reload(); }} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}

function RoutePreview() {
  const toast = useToast();
  const [model, setModel] = useState('');
  const [opts, setOpts] = useState({ stream: false, tools: false, vision: false });
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      setResult(await post('/api/admin/router/preview', { model, ...opts }));
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="پیش‌نمایش مسیر (بدون ارسال درخواست)">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="نام مدل یا Alias" className="min-w-[200px] flex-1">
          <Input className="ltr" value={model} onChange={(e) => setModel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && model && run()} placeholder="gpt-4o-mini" />
        </Field>
        {(['stream', 'tools', 'vision'] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 pb-2.5 text-xs">
            <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />
            {k === 'stream' ? 'Streaming' : k === 'tools' ? 'Tools' : 'Vision'}
          </label>
        ))}
        <Button variant="primary" icon="play" loading={busy} disabled={!model} onClick={run}>نمایش</Button>
      </div>
      {result && (
        <div className="mt-4 space-y-3">
          {result.notFound && <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">این مدل در Router تعریف نشده است (پاسخ 404).</div>}
          {result.steps.map((s: any, i: number) => (
            <div key={i} className="rounded-lg border border-line p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="num font-bold">{fa(i + 1)}.</span>
                <span className="ltr font-semibold">{s.label}</span>
                <Badge tone={s.source === 'fallback' ? 'warn' : 'blue'}>{{ alias: 'Alias', pinned: 'Provider مشخص', direct: 'مستقیم', fallback: 'Fallback' }[s.source as string] ?? s.source}</Badge>
                <Badge>{STRATEGY_LABELS[s.strategy] ?? s.strategy}</Badge>
              </div>
              {s.candidates.length ? (
                <ol className="space-y-1 text-xs">
                  {s.candidates.map((c: any, j: number) => (
                    <li key={j} className="flex flex-wrap items-center gap-2">
                      <span className="num text-muted">{fa(j + 1)})</span>
                      <span className="ltr">{c.provider}/{c.model}</span>
                      {c.key && <span className="text-muted">کلید: {c.key}</span>}
                      {c.circuit !== 'closed' && <Badge tone="warn">{c.circuit}</Badge>}
                      {c.virtual && <Badge>ثبت‌نشده (عبور مستقیم)</Badge>}
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="text-xs text-muted">کاندیدای قابل استفاده‌ای در این مرحله نیست.</div>
              )}
            </div>
          ))}
          {result.skipped.length > 0 && (
            <div className="rounded-lg bg-panel2 p-3 text-xs">
              <div className="mb-1 font-semibold text-muted">کنار گذاشته‌شده‌ها</div>
              <ul className="space-y-0.5">
                {result.skipped.map((s: any, i: number) => (
                  <li key={i}><span className="ltr">{s.provider}/{s.model}</span>{s.key && <span className="text-muted"> [{s.key}]</span>}: <span className="text-warn">{s.reason}</span></li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
