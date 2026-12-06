import { useState } from 'react';
import { useApi } from '../lib/hooks';
import { del, post, put } from '../lib/api';
import type { ApiError } from '../lib/api';
import { ago, dateTime, fa, ms } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconButton, Input, Loading, Modal, NumberInput, PageHeader, Select, StatusDot, Tabs, Textarea, Toggle, useConfirm, useToast, cx } from '../components/ui';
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
  headers?: Array<{ name: string; value: string; secret: boolean }>;
  options: {
    streamUsage?: boolean;
    anthropicVersion?: string;
    note?: string;
    authStyle?: 'bearer' | 'header' | 'query' | 'none';
    authHeaderName?: string;
    authPrefix?: string;
    authQueryParam?: string;
    paths?: { chat?: string; models?: string; embeddings?: string; responses?: string };
    extraBody?: Record<string, any>;
    dropParams?: string[];
    paramOverrides?: Record<string, any>;
    forwardOpenRouterFields?: boolean;
    retry?: { attempts?: number; backoffMs?: number };
    defaultModel?: string;
    custom?: any;
  };
  keys: KeyView[];
  modelCount: number;
  status: string;
  keylessCircuit: { state: string } | null;
  lastProbe: { ok: boolean; error: string | null; at: number; latencyMs: number; hint?: string | null } | null;
  lastTest: DiagSummary | null;
  modelSync: { state: 'running' | 'done'; ok: boolean | null; at: number; trigger: string; added?: number; total?: number; error?: string } | null;
  canListModels: boolean;
  rpmUsed: number;
}

interface DiagResult {
  check: 'connection' | 'chat' | 'stream' | 'tools';
  ok: boolean;
  skipped?: boolean;
  status: number | null;
  latencyMs: number;
  ttfbMs?: number | null;
  error: string | null;
  category: string | null;
  hint: string | null;
  output: string | null;
  models?: string[];
}
interface DiagSummary {
  at: number;
  model: string | null;
  ok: boolean;
  results: DiagResult[];
}

const CHECK_LABEL: Record<DiagResult['check'], string> = {
  connection: 'اتصال و دریافت مدل‌ها',
  chat: 'پیام واقعی (Chat)',
  stream: 'Streaming',
  tools: 'Tool Calling (فراخوانی ابزار ← نتیجه ← پاسخ)'
};

const CATEGORY_LABEL: Record<string, string> = {
  auth: 'کلید نامعتبر / بدون دسترسی',
  model_not_found: 'مدل پیدا نشد',
  base_url: 'Base URL اشتباه',
  protocol_mismatch: 'پروتکل نامتناسب',
  dns: 'دامنه پیدا نشد',
  connection_refused: 'سرویس در دسترس نیست',
  timeout: 'Timeout',
  tls: 'خطای TLS',
  ssrf_blocked: 'آدرس محلی مسدود است',
  rate_limit: 'محدودیت نرخ',
  quota: 'اعتبار تمام شده',
  provider_down: 'خطای سرور Provider',
  bad_request: 'درخواست نامعتبر',
  unsupported: 'پشتیبانی نمی‌شود',
  unknown: 'خطای نامشخص'
};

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
  const [diagFor, setDiagFor] = useState<ProviderView | null>(null);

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
          <EmptyState icon="providers" title="Providerی ثبت نشده است" desc="OpenAI، OpenRouter، Groq، Ollama، یا هر API دلخواه (OpenAI/Anthropic-compatible یا Custom HTTP) را اضافه کنید." action={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>افزودن Provider</Button>} />
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {data?.map((p) => (
            <ProviderCard key={p.id} p={p} adapters={meta.data?.adapters ?? []} reload={reload} onEdit={() => setEditing(p)} onAddKey={() => setKeyModal({ provider: p })} onEditKey={(k) => setKeyModal({ provider: p, key: k })} onErrors={() => setErrorsFor(p)} onDiagnose={() => setDiagFor(p)} />
          ))}
        </div>
      )}
      {editing && <ProviderModal provider={editing === 'new' ? null : editing} meta={meta.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {keyModal && <KeyModal provider={keyModal.provider} keyItem={keyModal.key} onClose={() => setKeyModal(null)} onSaved={() => { setKeyModal(null); reload(); }} />}
      {errorsFor && <ErrorsModal provider={errorsFor} onClose={() => setErrorsFor(null)} />}
      {diagFor && <DiagnoseModal provider={diagFor} onClose={() => setDiagFor(null)} onDone={reload} />}
    </>
  );
}

function ProviderCard({ p, adapters, reload, onEdit, onAddKey, onEditKey, onErrors, onDiagnose }: { p: ProviderView; adapters: any[]; reload: () => void; onEdit: () => void; onAddKey: () => void; onEditKey: (k: KeyView) => void; onErrors: () => void; onDiagnose: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const s = STATUS_LABEL[p.status] ?? STATUS_LABEL.healthy;
  const adapter = adapters.find((a) => a.id === p.adapter);

  const run = async (name: string, fn: () => Promise<void>) => {
    if (busy) return; // one action at a time (no duplicate requests)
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
            <h2 dir="auto" className="truncate font-semibold">{p.name}</h2>
            <Badge tone={s.tone}>{s.label}</Badge>
            <Badge tone="blue">{adapter?.label ?? p.adapter}</Badge>
          </div>
          <div className="ltr mt-1 truncate text-xs text-muted" title={p.baseUrl}>{p.baseUrl}</div>
          {p.options.note && <div dir="auto" className="mt-1 text-xs text-muted">{p.options.note}</div>}
          {p.options.note && <div dir="auto" className="mt-1 text-xs text-muted">{p.options.note}</div>}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
            <span>اولویت: <b className="num text-fg">{fa(p.priority)}</b></span>
            <span>وزن: <b className="num text-fg">{fa(p.weight)}</b></span>
            <span>RPM: <b className="num text-fg">{p.rpmLimit ? `${fa(p.rpmUsed)} / ${fa(p.rpmLimit)}` : 'نامحدود'}</b></span>
            <span>مدل‌ها: <b className="num text-fg">{fa(p.modelCount)}</b></span>
            {p.timeoutMs > 0 && <span>Timeout: <b className="num text-fg">{ms(p.timeoutMs)}</b></span>}
          </div>
          {p.modelSync && (
            <div dir="auto" className={cx('mt-1 text-[11px]', p.modelSync.state === 'running' ? 'text-muted' : p.modelSync.ok ? 'text-ok' : 'text-bad')}>
              {p.modelSync.state === 'running'
                ? 'در حال دریافت خودکار مدل‌ها…'
                : p.modelSync.ok
                  ? `دریافت مدل‌ها${p.modelSync.trigger === 'manual' ? '' : ' (خودکار)'}: ${fa(p.modelSync.added ?? 0)} جدید از ${fa(p.modelSync.total ?? 0)}`
                  : `دریافت مدل‌ها${p.modelSync.trigger === 'manual' ? '' : ' (خودکار)'} ناموفق: ${p.modelSync.error ?? ''}`}
              {p.modelSync.state !== 'running' && ` · ${ago(p.modelSync.at)}`}
            </div>
          )}
          {p.lastProbe && (
            <div className={cx('mt-1 text-[11px]', p.lastProbe.ok ? 'text-ok' : 'text-bad')}>
              آخرین بررسی: {p.lastProbe.ok ? `موفق (${ms(p.lastProbe.latencyMs)})` : p.lastProbe.error} · {ago(p.lastProbe.at)}
            </div>
          )}
          {p.lastTest && (
            <button type="button" onClick={onDiagnose} className={cx('mt-1 block text-right text-[11px] underline-offset-2 hover:underline', p.lastTest.ok ? 'text-ok' : 'text-bad')}>
              آخرین تست کامل: {fa(p.lastTest.results.filter((r) => r.ok).length)}/{fa(p.lastTest.results.length)} موفق
              {p.lastTest.results.filter((r) => !r.ok && r.category).slice(0, 1).map((r) => ` · ${CATEGORY_LABEL[r.category!] ?? r.category}`)} · {ago(p.lastTest.at)}
            </button>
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
          const bad = r.results.find((x: any) => !x.ok);
          toast(okCount === r.results.length ? `اتصال موفق (${fa(okCount)}/${fa(r.results.length)})` : `اتصال ناموفق${bad?.category ? ` [${CATEGORY_LABEL[bad.category] ?? bad.category}]` : ''}: ${bad?.error ?? ''}`, okCount === r.results.length ? 'ok' : 'bad');
          reload();
        })}>تست اتصال</Button>
        <Button size="sm" icon="sync" loading={busy === 'sync'} onClick={() => run('sync', async () => {
          const r = await post(`/api/admin/providers/${p.id}/sync-models`);
          toast(`${fa(r.added)} مدل جدید اضافه شد (از ${fa(r.total)})`);
          reload();
        })}>دریافت مدل‌ها</Button>
        <Button size="sm" icon="flask" onClick={onDiagnose}>تست کامل</Button>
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

type Tab = 'general' | 'auth' | 'advanced' | 'custom';

const SAMPLE_CUSTOM = {
  requestTemplate: '',
  content: 'output.text',
  finishReason: '',
  promptTokens: '',
  completionTokens: '',
  model: '',
  error: '',
  listPath: '',
  idField: 'id',
  streamMode: 'none' as 'none' | 'sse' | 'ndjson',
  deltaPath: '',
  streamFinish: '',
  streamPrompt: '',
  streamCompletion: '',
  doneValue: ''
};

function ProviderModal({ provider, meta, onClose, onSaved }: { provider: ProviderView | null; meta: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const isNew = !provider;
  const o = provider?.options ?? {};
  const c = o.custom;
  const [tab, setTab] = useState<Tab>('general');
  const [form, setForm] = useState({
    name: provider?.name ?? '',
    adapter: provider?.adapter ?? 'openai-compatible',
    baseUrl: provider?.baseUrl ?? '',
    priority: provider?.priority ?? 100,
    weight: provider?.weight ?? 1,
    rpmLimit: provider?.rpmLimit ?? 0,
    timeoutMs: provider?.timeoutMs ?? 0,
    enabled: provider?.enabled ?? true,
    streamUsage: o.streamUsage ?? true,
    anthropicVersion: o.anthropicVersion ?? '',
    apiKey: '',
    keyLabel: 'کلید اصلی',
    authStyle: (o.authStyle ?? '') as '' | 'bearer' | 'header' | 'query' | 'none',
    authHeaderName: o.authHeaderName ?? '',
    authPrefix: o.authPrefix ?? '',
    authQueryParam: o.authQueryParam ?? '',
    pathChat: o.paths?.chat ?? '',
    pathModels: o.paths?.models ?? '',
    pathEmbeddings: o.paths?.embeddings ?? '',
    extraBody: o.extraBody ? JSON.stringify(o.extraBody, null, 2) : '',
    pathResponses: o.paths?.responses ?? '',
    dropParams: (o.dropParams ?? []).join(', '),
    paramOverrides: o.paramOverrides ? JSON.stringify(o.paramOverrides, null, 2) : '',
    forwardOpenRouterFields: !!o.forwardOpenRouterFields,
    retryAttempts: o.retry?.attempts != null ? String(o.retry.attempts) : '',
    retryBackoffMs: o.retry?.backoffMs != null ? String(o.retry.backoffMs) : '',
    defaultModel: o.defaultModel ?? '',
    note: o.note ?? '',
    manualModels: ''
  });
  const [cf, setCf] = useState(() =>
    c
      ? {
          requestTemplate: c.requestTemplate,
          content: c.response?.content ?? '',
          finishReason: c.response?.finishReason ?? '',
          promptTokens: c.response?.promptTokens ?? '',
          completionTokens: c.response?.completionTokens ?? '',
          model: c.response?.model ?? '',
          error: c.response?.error ?? '',
          listPath: c.models?.listPath ?? '',
          idField: c.models?.idField ?? 'id',
          streamMode: c.stream?.mode ?? 'none',
          deltaPath: c.stream?.deltaPath ?? '',
          streamFinish: c.stream?.finishReasonPath ?? '',
          streamPrompt: c.stream?.promptTokensPath ?? '',
          streamCompletion: c.stream?.completionTokensPath ?? '',
          doneValue: c.stream?.doneValue ?? ''
        }
      : { ...SAMPLE_CUSTOM, requestTemplate: meta?.customHttp?.defaultTemplate ?? '{\n  "model": "{{model}}",\n  "messages": "{{messages}}"\n}' }
  );
  const [headers, setHeaders] = useState<Array<{ k: string; v: string; secret?: boolean }>>(
    provider?.headers?.map((h) => ({ k: h.name, v: h.value, secret: h.secret })) ?? provider?.headerNames.map((k) => ({ k, v: '' })) ?? []
  );
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));
  const setC = (k: string, v: any) => setCf((f) => ({ ...f, [k]: v }));
  const isCustom = form.adapter === 'custom-http';

  const applyPreset = (id: string) => {
    const p = meta?.presets?.find((x: any) => x.id === id);
    if (!p) return;
    setForm((f) => ({ ...f, adapter: p.adapter, baseUrl: p.baseUrl, name: f.name || (id.startsWith('custom') ? '' : id) }));
  };

  const headerObj = () => Object.fromEntries(headers.filter((h) => h.k.trim()).map((h) => [h.k.trim(), h.v]));

  const buildOptions = () => {
    let extraBody: any;
    if (form.extraBody.trim()) {
      try {
        extraBody = JSON.parse(form.extraBody);
      } catch {
        throw new Error('پارامترهای اضافهٔ بدنه باید JSON معتبر باشد');
      }
      if (!extraBody || typeof extraBody !== 'object' || Array.isArray(extraBody)) throw new Error('پارامترهای اضافهٔ بدنه باید یک شیء JSON باشد');
    }
    let paramOverrides: any;
    if (form.paramOverrides.trim()) {
      try {
        paramOverrides = JSON.parse(form.paramOverrides);
      } catch {
        throw new Error('پارامترهای اجباری باید JSON معتبر باشد');
      }
      if (!paramOverrides || typeof paramOverrides !== 'object' || Array.isArray(paramOverrides)) throw new Error('پارامترهای اجباری باید یک شیء JSON باشد');
    }
    const dropParams = form.dropParams.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    const retry: any = {};
    if (form.retryAttempts.trim()) retry.attempts = Math.max(0, Math.min(5, Number(form.retryAttempts) || 0));
    if (form.retryBackoffMs.trim()) retry.backoffMs = Math.max(0, Math.min(30000, Number(form.retryBackoffMs) || 0));
    const opt: any = {
      streamUsage: form.streamUsage,
      ...(dropParams.length ? { dropParams } : {}),
      ...(paramOverrides ? { paramOverrides } : {}),
      ...(form.forwardOpenRouterFields ? { forwardOpenRouterFields: true } : {}),
      ...(Object.keys(retry).length ? { retry } : {}),
      ...(form.adapter === 'anthropic' && form.anthropicVersion ? { anthropicVersion: form.anthropicVersion } : {}),
      ...(form.authStyle ? { authStyle: form.authStyle } : {}),
      ...(form.authStyle === 'header' ? { authHeaderName: form.authHeaderName.trim(), authPrefix: form.authPrefix } : {}),
      ...(form.authStyle === 'query' ? { authQueryParam: form.authQueryParam.trim() } : {}),
      paths: { chat: form.pathChat.trim(), models: form.pathModels.trim(), embeddings: form.pathEmbeddings.trim(), responses: form.pathResponses.trim() },
      ...(extraBody ? { extraBody } : {}),
      ...(form.defaultModel.trim() ? { defaultModel: form.defaultModel.trim() } : {}),
      ...(form.note.trim() ? { note: form.note.trim() } : {})
    };
    if (isCustom) {
      const t = (s: string) => s.trim() || undefined;
      opt.custom = {
        requestTemplate: cf.requestTemplate,
        response: { content: cf.content.trim(), finishReason: t(cf.finishReason), promptTokens: t(cf.promptTokens), completionTokens: t(cf.completionTokens), model: t(cf.model), error: t(cf.error) },
        models: { listPath: t(cf.listPath), idField: t(cf.idField) },
        stream: cf.streamMode === 'none' ? { mode: 'none' } : { mode: cf.streamMode, deltaPath: t(cf.deltaPath), finishReasonPath: t(cf.streamFinish), promptTokensPath: t(cf.streamPrompt), completionTokensPath: t(cf.streamCompletion), doneValue: t(cf.doneValue) }
      };
    }
    return opt;
  };

  const doTest = async () => {
    setTest(null);
    setErr(null);
    setBusy(true);
    try {
      const r = await post('/api/admin/providers/test-draft', {
        adapter: form.adapter,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey || undefined,
        headers: headerObj(),
        options: buildOptions(),
        providerId: provider?.id
      });
      setTest(r.ok ? { ok: true, text: `اتصال موفق · ${r.modelCount ? `${fa(r.modelCount)} مدل` : 'درخواست واقعی پاسخ داد'} · ${ms(r.latencyMs)}` } : { ok: false, text: `${r.category ? `[${CATEGORY_LABEL[r.category] ?? r.category}] ` : ''}${r.error ?? 'ناموفق'}${r.hint ? ` — ${r.hint}` : ''}` });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const doDetect = async () => {
    setTest(null);
    setErr(null);
    setBusy(true);
    try {
      const r = await post('/api/admin/providers/detect', { baseUrl: form.baseUrl, apiKey: form.apiKey || undefined, providerId: provider?.id });
      if (r.suggestion) {
        setForm((f) => ({ ...f, adapter: r.suggestion.adapter, baseUrl: r.suggestion.baseUrl }));
        const label = meta?.adapters?.find((a: any) => a.id === r.suggestion.adapter)?.label ?? r.suggestion.adapter;
        const hit = r.results.find((x: any) => x.ok && x.adapter === r.suggestion.adapter && x.baseUrl === r.suggestion.baseUrl);
        setTest({ ok: true, text: `پروتکل تشخیص داده شد: ${label} · ${r.suggestion.baseUrl} · ${fa(hit?.modelCount ?? 0)} مدل (بر اساس شکل پاسخ واقعی سرور؛ قبل از ذخیره بررسی کنید)` });
      } else {
        const why = r.results.map((x: any) => `${x.adapter} ${x.baseUrl}: ${x.status ?? '—'}${x.category ? ` ${CATEGORY_LABEL[x.category] ?? x.category}` : ''}`).join(' | ');
        setTest({ ok: false, text: `هیچ پروتکلی با پاسخ سرور جور نشد. پروتکل را دستی انتخاب کنید. (${why})` });
      }
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const doMessage = async () => {
    if (!provider) return;
    setTest(null);
    setBusy(true);
    try {
      const r = await post(`/api/admin/providers/${provider.id}/test-message`, { model: form.defaultModel.trim() || undefined, prompt: 'سلام! فقط بگو OK' });
      setTest(r.valid ? { ok: true, text: `پاسخ ${r.upstreamModel}: «${r.output}» · ${ms(r.latencyMs)}` } : { ok: false, text: r.error ?? 'پاسخ نامعتبر' });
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
        options: buildOptions()
      };
      let id = provider?.id;
      if (isNew) {
        if (form.apiKey) {
          body.apiKey = form.apiKey;
          body.keyLabel = form.keyLabel || 'کلید اصلی';
        }
        id = (await post('/api/admin/providers', body)).id;
      } else {
        try {
          await put(`/api/admin/providers/${provider!.id}`, body);
        } catch (e) {
          if ((e as ApiError).code !== 'confirm_key_transfer') throw e;
          if (!(await confirm({ title: 'انتقال کلیدها به میزبان جدید', message: (e as Error).message, confirmText: 'بله، ذخیره کن', danger: true }))) return;
          await put(`/api/admin/providers/${provider!.id}`, { ...body, confirmKeyTransfer: true });
        }
      }
      const manual = form.manualModels.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
      let added = 0;
      for (const m of manual) {
        try {
          await post('/api/admin/models', { providerId: id, upstreamId: m });
          added++;
        } catch {
          /* duplicate */
        }
      }
      let synced = '';
      const canList = !isCustom || !!form.pathModels.trim();
      if (isNew && canList) {
        try {
          const r = await post(`/api/admin/providers/${id}/sync-models`, {});
          synced = ` · ${fa(r.total)} مدل دریافت شد`;
        } catch {
          synced = ' · دریافت خودکار مدل‌ها ناموفق بود';
        }
      }
      toast(`${isNew ? 'Provider اضافه شد' : 'تغییرات ذخیره شد'}${added ? ` · ${fa(added)} مدل دستی` : ''}${synced}`);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const adapter = meta?.adapters?.find((a: any) => a.id === form.adapter);
  const tabs: Array<{ value: Tab; label: string }> = [
    { value: 'general', label: 'عمومی' },
    { value: 'auth', label: 'احراز هویت و هدرها' },
    { value: 'advanced', label: 'مسیرها و پارامترها' },
    ...(isCustom ? [{ value: 'custom' as Tab, label: 'Custom HTTP' }] : [])
  ];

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
          {!isNew && <Button loading={busy} onClick={doMessage}>پیام تست</Button>}
          <Button variant="ghost" onClick={onClose}>انصراف</Button>
        </>
      }
    >
      <div className="mb-4 overflow-x-auto">
        <Tabs value={tab} onChange={setTab} items={tabs} />
      </div>
      {tab === 'general' && (
        <div className="grid gap-4 sm:grid-cols-2">
          {isNew && (
            <Field label="الگوی آماده" className="sm:col-span-2" hint="فقط فرم را پر می‌کند؛ برای سرویس جدید یکی از گزینه‌های «سفارشی» را انتخاب کنید.">
              <Select defaultValue="" onChange={(e) => applyPreset(e.target.value)}>
                <option value="" disabled>انتخاب سرویس…</option>
                {meta?.presets?.map((p: any) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
          )}
          <Field label="نام Provider" hint="هر نامی (فارسی، فاصله، …) به‌جز «/». در نام مدل‌ها: نام/مدل">
            <Input dir="auto" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="My Provider" maxLength={128} />
          </Field>
          <Field label="پروتکل API" hint={adapter?.description}>
            <div className="flex gap-2">
              <Select value={form.adapter} onChange={(e) => set('adapter', e.target.value)}>
                {meta?.adapters?.map((a: any) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </Select>
              <Button size="md" variant="secondary" loading={busy} disabled={!form.baseUrl.trim()} onClick={doDetect} title="با درخواست واقعی به Base URL، پروتکل را از روی شکل پاسخ حدس می‌زند (اختیاری)">تشخیص</Button>
            </div>
          </Field>
          <Field label="Base URL" className="sm:col-span-2" hint="هر دامنه‌ای مجاز است. آدرس‌های محلی/LAN فقط با فعال بودن «اجازهٔ آدرس محلی» در تنظیمات.">
            <Input className="ltr" value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="https://api.example.com/v1" />
          </Field>
          {isNew && (
            <>
              <Field label="API Key (اختیاری)" hint="رمزنگاری‌شده ذخیره می‌شود و دیگر نمایش داده نمی‌شود. کلیدهای بیشتر را بعداً اضافه کنید.">
                <Input className="ltr" type="password" autoComplete="off" value={form.apiKey} onChange={(e) => set('apiKey', e.target.value)} />
              </Field>
              <Field label="نام کلید">
                <Input value={form.keyLabel} onChange={(e) => set('keyLabel', e.target.value)} />
              </Field>
            </>
          )}
          <Field label="مدل پیش‌فرض" hint="برای درخواست با نام خود Provider، تست اتصال و پیام تست">
            <Input className="ltr" value={form.defaultModel} onChange={(e) => set('defaultModel', e.target.value)} placeholder="model-id" />
          </Field>
          <Field label="Model IDهای دستی" hint="هر خط یک مدل؛ هنگام ذخیره اضافه می‌شوند">
            <Textarea className="ltr min-h-[42px]" rows={2} value={form.manualModels} onChange={(e) => set('manualModels', e.target.value)} placeholder={'model-a\nmodel-b'} />
          </Field>
          <Field label="یادداشت / توضیحات" className="sm:col-span-2" hint="اختیاری؛ فقط در پنل نمایش داده می‌شود">
            <Input dir="auto" value={form.note} onChange={(e) => set('note', e.target.value)} maxLength={500} placeholder="مثلاً: حساب رایگان، فقط مدل‌های چت" />
          </Field>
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
          {form.adapter === 'openai-compatible' && (
            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <span className="text-sm">درخواست usage در Stream</span>
              <Toggle checked={form.streamUsage} onChange={(v) => set('streamUsage', v)} />
            </div>
          )}
        </div>
      )}
      {tab === 'auth' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="روش ارسال API Key" className="sm:col-span-2" hint="پیش‌فرض پروتکل: OpenAI/Custom → Bearer، Anthropic → x-api-key">
            <Select value={form.authStyle} onChange={(e) => set('authStyle', e.target.value)}>
              <option value="">پیش‌فرض پروتکل</option>
              <option value="bearer">Authorization: Bearer KEY</option>
              <option value="header">هدر سفارشی</option>
              <option value="query">پارامتر Query در URL</option>
              <option value="none">بدون احراز هویت</option>
            </Select>
          </Field>
          {form.authStyle === 'header' && (
            <>
              <Field label="نام هدر">
                <Input className="ltr" value={form.authHeaderName} onChange={(e) => set('authHeaderName', e.target.value)} placeholder="api-key" />
              </Field>
              <Field label="پیشوند مقدار (اختیاری)">
                <Input className="ltr" value={form.authPrefix} onChange={(e) => set('authPrefix', e.target.value)} placeholder="Token " />
              </Field>
            </>
          )}
          {form.authStyle === 'query' && (
            <Field label="نام پارامتر Query">
              <Input className="ltr" value={form.authQueryParam} onChange={(e) => set('authQueryParam', e.target.value)} placeholder="key" />
            </Field>
          )}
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
            <div className="mb-2 text-[11px] text-muted">مقادیر حساس (کلید/توکن) پس از ذخیره فقط ماسک‌شده نمایش داده می‌شوند؛ برای حفظ مقدار قبلی آن را تغییر ندهید.</div>
            <div className="space-y-2">
              {headers.map((h, i) => (
                <div key={i} className="flex gap-2">
                  <Input className="ltr" placeholder="Header-Name" value={h.k} onChange={(e) => setHeaders((x) => x.map((y, j) => (j === i ? { ...y, k: e.target.value } : y)))} />
                  <Input className="ltr" placeholder="value" value={h.v} onFocus={() => h.secret && h.v.startsWith('••••') && setHeaders((x) => x.map((y, j) => (j === i ? { ...y, v: '', secret: false } : y)))} onChange={(e) => setHeaders((x) => x.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} />
                  <IconButton icon="trash" label="حذف هدر" onClick={() => setHeaders((x) => x.filter((_, j) => j !== i))} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {tab === 'advanced' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="text-[11px] text-muted sm:col-span-2">مسیرها نسبت به Base URL هستند (مثل <span className="ltr inline-block">/v2/chat</span>). خالی = مسیر پیش‌فرض پروتکل. <span className="ltr inline-block">{'{{model}}'}</span> با شناسهٔ مدل جایگزین می‌شود.</div>
          <Field label="مسیر Chat">
            <Input className="ltr" value={form.pathChat} onChange={(e) => set('pathChat', e.target.value)} placeholder={form.adapter === 'anthropic' ? '/messages' : form.adapter === 'gemini' ? '/models/{{model}}:generateContent' : '/chat/completions'} />
          </Field>
          <Field label="مسیر لیست مدل‌ها" hint={isCustom ? 'خالی = دریافت خودکار غیرفعال (تست اتصال با پیام واقعی)' : undefined}>
            <Input className="ltr" value={form.pathModels} onChange={(e) => set('pathModels', e.target.value)} placeholder="/models" />
          </Field>
          {form.adapter === 'openai-compatible' && (
            <Field label="مسیر Embeddings">
              <Input className="ltr" value={form.pathEmbeddings} onChange={(e) => set('pathEmbeddings', e.target.value)} placeholder="/embeddings" />
            </Field>
          )}
          <Field label="پارامترهای پیش‌فرض بدنه (JSON)" className="sm:col-span-2" hint="به همهٔ درخواست‌ها اضافه می‌شود؛ مقادیر ارسالی کلاینت اولویت دارند.">
            <Textarea className="ltr font-mono text-xs" rows={4} value={form.extraBody} onChange={(e) => set('extraBody', e.target.value)} placeholder={'{ "top_k": 40 }'} />
          </Field>
          {form.adapter === 'openai-compatible' && (
            <Field label="مسیر Responses API">
              <Input className="ltr" value={form.pathResponses} onChange={(e) => set('pathResponses', e.target.value)} placeholder="/responses" />
            </Field>
          )}
          <Field label="پارامترهایی که هرگز ارسال نشوند" hint="با کاما جدا کنید؛ مثل reasoning_effort, parallel_tool_calls. پارامترهایی که Provider با خطای 400 رد کند خودکار حذف و به‌خاطر سپرده می‌شوند.">
            <Input className="ltr" value={form.dropParams} onChange={(e) => set('dropParams', e.target.value)} placeholder="reasoning_effort, parallel_tool_calls" />
          </Field>
          <Field label="پارامترهای اجباری (JSON)" hint="روی درخواست کلاینت نوشته می‌شود؛ مقدار null یعنی حذف.">
            <Textarea className="ltr font-mono text-xs" rows={3} value={form.paramOverrides} onChange={(e) => set('paramOverrides', e.target.value)} placeholder={'{ "max_tokens": 4096 }'} />
          </Field>
          <Field label="تعداد Retry روی همین Provider" hint="فقط خطاهای قبل از شروع پاسخ؛ خالی = تنظیم سراسری">
            <Input className="ltr" inputMode="numeric" value={form.retryAttempts} onChange={(e) => set('retryAttempts', e.target.value)} placeholder="1" />
          </Field>
          <Field label="تأخیر پایهٔ Retry (ms)" hint="دوبرابر در هر تلاش (backoff)">
            <Input className="ltr" inputMode="numeric" value={form.retryBackoffMs} onChange={(e) => set('retryBackoffMs', e.target.value)} placeholder="250" />
          </Field>
          <Field label="ارسال فیلدهای مخصوص OpenRouter" hint="provider / transforms / route / plugins؛ برای سرورهای غیر OpenRouter به‌طور پیش‌فرض حذف می‌شوند">
            <Toggle checked={form.forwardOpenRouterFields} onChange={(v) => set('forwardOpenRouterFields', v)} />
          </Field>
        </div>
      )}
      {tab === 'custom' && isCustom && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="قالب درخواست (JSON)" className="sm:col-span-2" hint={<span>Placeholderها: <span className="ltr inline-block">{(meta?.customHttp?.placeholders ?? []).map((p: string) => `{{${p}}}`).join(' ')}</span> — مقدار کامل «{'{{x}}'}» نوع واقعی (آرایه/عدد) را می‌گذارد و مقدار خالی حذف می‌شود.</span>}>
            <Textarea className="ltr font-mono text-xs" rows={7} value={cf.requestTemplate} onChange={(e) => setC('requestTemplate', e.target.value)} />
          </Field>
          <div className="text-[11px] text-muted sm:col-span-2">نگاشت پاسخ با مسیر JSON (مثل <span className="ltr inline-block">output.text</span> یا <span className="ltr inline-block">choices[0].message.content</span>) — بدون اجرای کد.</div>
          <Field label="مسیر محتوا *"><Input className="ltr" value={cf.content} onChange={(e) => setC('content', e.target.value)} placeholder="output.text" /></Field>
          <Field label="مسیر finish reason"><Input className="ltr" value={cf.finishReason} onChange={(e) => setC('finishReason', e.target.value)} placeholder="output.stop" /></Field>
          <Field label="مسیر توکن ورودی"><Input className="ltr" value={cf.promptTokens} onChange={(e) => setC('promptTokens', e.target.value)} placeholder="usage.input" /></Field>
          <Field label="مسیر توکن خروجی"><Input className="ltr" value={cf.completionTokens} onChange={(e) => setC('completionTokens', e.target.value)} placeholder="usage.output" /></Field>
          <Field label="مسیر نام مدل"><Input className="ltr" value={cf.model} onChange={(e) => setC('model', e.target.value)} placeholder="model" /></Field>
          <Field label="مسیر خطا"><Input className="ltr" value={cf.error} onChange={(e) => setC('error', e.target.value)} placeholder="error" /></Field>
          <Field label="لیست مدل‌ها: مسیر آرایه"><Input className="ltr" value={cf.listPath} onChange={(e) => setC('listPath', e.target.value)} placeholder="data" /></Field>
          <Field label="لیست مدل‌ها: فیلد شناسه"><Input className="ltr" value={cf.idField} onChange={(e) => setC('idField', e.target.value)} placeholder="id" /></Field>
          <Field label="Streaming" hint="بدون Streaming، ArshiaRouter پاسخ کامل را به SSE تبدیل می‌کند.">
            <Select value={cf.streamMode} onChange={(e) => setC('streamMode', e.target.value)}>
              <option value="none">غیرفعال (SSE ساختگی)</option>
              <option value="sse">SSE (data: …)</option>
              <option value="ndjson">NDJSON (هر خط یک JSON)</option>
            </Select>
          </Field>
          {cf.streamMode !== 'none' && (
            <>
              <Field label="مسیر delta *"><Input className="ltr" value={cf.deltaPath} onChange={(e) => setC('deltaPath', e.target.value)} placeholder="delta.text" /></Field>
              <Field label="مسیر finish در Stream"><Input className="ltr" value={cf.streamFinish} onChange={(e) => setC('streamFinish', e.target.value)} placeholder="done" /></Field>
              <Field label="مقدار پایان Stream"><Input className="ltr" value={cf.doneValue} onChange={(e) => setC('doneValue', e.target.value)} placeholder="[DONE]" /></Field>
              <Field label="مسیر توکن ورودی (Stream)"><Input className="ltr" value={cf.streamPrompt} onChange={(e) => setC('streamPrompt', e.target.value)} /></Field>
              <Field label="مسیر توکن خروجی (Stream)"><Input className="ltr" value={cf.streamCompletion} onChange={(e) => setC('streamCompletion', e.target.value)} /></Field>
            </>
          )}
        </div>
      )}
      {test && <div className={cx('mt-4 break-words rounded-lg border px-3 py-2 text-xs', test.ok ? 'border-ok/30 bg-ok/10 text-ok' : 'border-bad/30 bg-bad/10 text-bad')}>{test.text}</div>}
      {err && <div className="mt-4 break-words rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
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

function DiagnoseModal({ provider, onClose, onDone }: { provider: ProviderView; onClose: () => void; onDone: () => void }) {
  const models = useApi<any[]>('/api/admin/models');
  const own = (models.data ?? []).filter((m) => m.providerId === provider.id);
  const [model, setModel] = useState(provider.options.defaultModel ?? provider.lastTest?.model ?? '');
  const [checks, setChecks] = useState<Record<DiagResult['check'], boolean>>({ connection: true, chat: true, stream: true, tools: true });
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<DiagSummary | null>(provider.lastTest);
  const [err, setErr] = useState<string | null>(null);
  const runTests = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const list = (Object.keys(checks) as Array<DiagResult['check']>).filter((k) => checks[k]);
      const r = await post<DiagSummary>(`/api/admin/providers/${provider.id}/diagnose`, { model: model.trim() || undefined, checks: list });
      setRes(r);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open wide onClose={onClose} title={`تست کامل — ${provider.name}`} footer={<><Button variant="primary" icon="play" loading={busy} onClick={runTests} disabled={!Object.values(checks).some(Boolean)}>اجرای تست‌ها</Button><Button variant="ghost" onClick={onClose}>بستن</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="مدل برای تست" hint="خالی = مدل پیش‌فرض Provider یا اولین مدل چت. هر شناسه‌ای (حتی ثبت‌نشده) قابل تست است.">
          <Input className="ltr" list="diag-models" value={model} onChange={(e) => setModel(e.target.value)} placeholder="model-id" />
          <datalist id="diag-models">{own.map((m) => <option key={m.id} value={m.upstreamId} />)}</datalist>
        </Field>
        <div>
          <span className="label">تست‌ها</span>
          <div className="grid gap-1.5">
            {(Object.keys(CHECK_LABEL) as Array<DiagResult['check']>).map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={checks[k]} onChange={(e) => setChecks((c) => ({ ...c, [k]: e.target.checked }))} />
                {CHECK_LABEL[k]}
              </label>
            ))}
          </div>
        </div>
      </div>
      <p className="mt-3 text-[11px] text-muted">همهٔ تست‌ها درخواست واقعی به Provider می‌فرستند (بدون Fallback) و نتیجه ذخیره می‌شود.</p>
      {err && <div className="mt-3 break-words rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
      {busy && <div className="mt-3 flex items-center gap-2 text-xs text-muted"><Loading /></div>}
      {res && !busy && (
        <div className="mt-4">
          <div className="mb-2 text-xs text-muted">
            {res.model ? <>مدل: <span className="ltr font-medium text-fg">{res.model}</span> · </> : null}{dateTime(res.at)}
          </div>
          <ul className="space-y-2">
            {res.results.map((r) => (
              <li key={r.check} className={cx('rounded-lg border px-3 py-2 text-xs', r.ok ? 'border-ok/30 bg-ok/5' : r.skipped ? 'border-line bg-panel2' : 'border-bad/30 bg-bad/5')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-medium">
                    <StatusDot tone={r.ok ? 'ok' : r.skipped ? 'muted' : 'bad'} />
                    {CHECK_LABEL[r.check]}
                  </span>
                  <span className="flex items-center gap-2 text-muted">
                    {r.status != null && <Badge tone={r.ok ? 'ok' : 'bad'}>HTTP {fa(r.status)}</Badge>}
                    {r.latencyMs > 0 && <span className="num">{ms(r.latencyMs)}</span>}
                    {r.category && <Badge tone="warn">{CATEGORY_LABEL[r.category] ?? r.category}</Badge>}
                  </span>
                </div>
                {r.output && <div className="ltr mt-1 break-words text-muted">{r.output}</div>}
                {r.error && <div className="ltr mt-1 break-words text-bad">{r.error}</div>}
                {r.hint && <div className="mt-1 text-warn">{r.hint}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
