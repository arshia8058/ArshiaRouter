import type { ReactNode } from 'react';
import { ago, fa, ms } from '../lib/format';
import { Badge } from './ui';

export interface ModelTest {
  id: number;
  ts: number;
  batchId: string | null;
  modelId: number | null;
  providerId: number | null;
  providerName: string;
  upstreamModel: string;
  mode: 'chat' | 'stream' | 'embeddings';
  success: boolean;
  valid: boolean;
  httpStatus: number | null;
  latencyMs: number;
  ttfbMs: number | null;
  responseModel: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  output: string | null;
  error: string | null;
}

export const MODE_LABEL: Record<string, string> = { chat: 'چت', stream: 'Stream', embeddings: 'Embedding' };

export function TestStatusBadge({ status, at }: { status: string | null | undefined; at?: number | null }) {
  const m: Record<string, { t: 'ok' | 'warn' | 'bad'; l: string }> = {
    ok: { t: 'ok', l: 'در دسترس' },
    invalid: { t: 'warn', l: 'پاسخ نامعتبر' },
    error: { t: 'bad', l: 'خطا' }
  };
  const x = status ? m[status] : null;
  if (!x) return <Badge>تست‌نشده</Badge>;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge tone={x.t}>{x.l}</Badge>
      {at ? <span className="text-[10px] text-muted">{ago(at)}</span> : null}
    </span>
  );
}

export function resultTone(r: Pick<ModelTest, 'success' | 'valid'>): 'ok' | 'warn' | 'bad' {
  return r.success && r.valid ? 'ok' : r.success ? 'warn' : 'bad';
}

export function resultLabel(r: Pick<ModelTest, 'success' | 'valid'>): string {
  return r.success && r.valid ? 'موفق' : r.success ? 'پاسخ نامعتبر' : 'ناموفق';
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-panel2/50 px-3 py-2">
      <div className="text-[10.5px] text-muted">{label}</div>
      <div className="mt-0.5 truncate text-sm font-semibold">{children}</div>
    </div>
  );
}

/** Full detail of one real model test. */
export function TestResultView({ r }: { r: ModelTest }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={resultTone(r)}>{resultLabel(r)}</Badge>
        <span className="ltr text-sm font-medium">{r.providerName}/{r.upstreamModel}</span>
        <Badge>{MODE_LABEL[r.mode] ?? r.mode}</Badge>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Cell label="وضعیت HTTP"><span className="num ltr">{r.httpStatus ?? '—'}</span></Cell>
        <Cell label="زمان پاسخ کامل">{ms(r.latencyMs)}</Cell>
        <Cell label="زمان تا اولین بایت">{ms(r.ttfbMs)}</Cell>
        <Cell label="مدل پاسخ‌دهنده"><span className="ltr">{r.responseModel ?? '—'}</span></Cell>
        <Cell label="توکن ورودی">{r.promptTokens != null ? fa(r.promptTokens) : 'گزارش نشد'}</Cell>
        <Cell label="توکن خروجی">{r.completionTokens != null ? fa(r.completionTokens) : 'گزارش نشد'}</Cell>
      </div>
      {r.output ? (
        <div>
          <div className="mb-1 text-[11px] text-muted">پاسخ مدل</div>
          <div className="ltr max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-panel2 p-3 text-xs">{r.output}</div>
        </div>
      ) : null}
      {r.error ? (
        <div>
          <div className="mb-1 text-[11px] text-muted">خطای API (اطلاعات حساس حذف شده)</div>
          <div className="ltr max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-bad/30 bg-bad/10 p-3 text-xs text-bad">{r.error}</div>
        </div>
      ) : null}
    </div>
  );
}
