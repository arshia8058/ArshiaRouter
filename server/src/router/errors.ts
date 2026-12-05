export type ErrorKind = 'transient' | 'rate_limit' | 'quota' | 'auth' | 'model_unavailable' | 'client' | 'ssrf' | 'unknown';

export interface ClassifiedError {
  kind: ErrorKind;
  status: number;
  message: string;
  /** Retry on the same candidate is sensible. */
  retrySame: boolean;
  /** Moving to another candidate is sensible. */
  failover: boolean;
  /** Counts toward the circuit breaker. */
  countsForCircuit: boolean;
  retryAfterMs?: number;
  upstreamBody?: string;
}

const QUOTA_RE = /(insufficient[_ ]quota|quota|billing|credit|exceeded your current|payment required|out of credits)/i;
const CONTEXT_RE = /(context[_ ]length|maximum context|too many tokens|max_tokens)/i;

export function parseRetryAfter(value: string | string[] | undefined): number | undefined {
  if (!value) return undefined;
  const v = Array.isArray(value) ? value[0] : value;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, Math.min(secs * 1000, 24 * 3600_000));
  const date = Date.parse(v);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 24 * 3600_000));
  return undefined;
}

export function extractUpstreamMessage(body: string): string {
  if (!body) return '';
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.message ?? j?.error ?? j?.detail;
    if (typeof m === 'string') return m.slice(0, 500);
    if (m) return JSON.stringify(m).slice(0, 500);
  } catch {
    /* not json */
  }
  return body.slice(0, 300);
}

const HARD_QUOTA_RE = /(insufficient[_ ]quota|exceeded your current quota|credit balance|out of credits|billing)/i;

/** Retry hint inside an error message: "retry after 28s", "try again in 1.5 seconds", "retry in 2 minutes". */
export function retryHintMs(message: string): number | undefined {
  const m = /(?:retry|try again)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)?\b/i.exec(message);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const u = (m[2] ?? 's').toLowerCase();
  const ms = u.startsWith('ms') || u.startsWith('milli') ? n : u.startsWith('m') ? n * 60_000 : n * 1000;
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined;
}

/** Classify an upstream HTTP error response. */
export function classifyHttpError(status: number, body: string, headers: Record<string, string | string[] | undefined> = {}): ClassifiedError {
  const message = extractUpstreamMessage(body) || `Upstream returned HTTP ${status}`;
  const hinted = retryHintMs(message);
  const retryAfterMs = parseRetryAfter(headers['retry-after']) ?? hinted;
  const base = { status, message, upstreamBody: body.slice(0, 2000), retryAfterMs };
  // "Free limit reached … retry after 28s" (some providers answer 402 for short per-IP limits): a short
  // rate limit, not an exhausted account — cool the key down for the hinted time instead of the quota cooldown.
  if ((status === 402 || status === 429) && hinted != null && hinted <= 10 * 60_000 && !HARD_QUOTA_RE.test(message)) {
    return { ...base, kind: 'rate_limit', retrySame: false, failover: true, countsForCircuit: false };
  }
  if (status === 402 || (status === 429 && QUOTA_RE.test(message))) {
    return { ...base, kind: 'quota', retrySame: false, failover: true, countsForCircuit: false };
  }
  if (status === 429) return { ...base, kind: 'rate_limit', retrySame: false, failover: true, countsForCircuit: false };
  // Gemini answers an invalid key with 400 INVALID_ARGUMENT + reason API_KEY_INVALID
  if (status === 400 && /API_KEY_INVALID|API key not valid|API key expired/i.test(`${message} ${body.slice(0, 2000)}`)) {
    return { ...base, kind: 'auth', retrySame: false, failover: true, countsForCircuit: true };
  }
  if (status === 401 || status === 403) return { ...base, kind: 'auth', retrySame: false, failover: true, countsForCircuit: true };
  if (status === 404) return { ...base, kind: 'model_unavailable', retrySame: false, failover: true, countsForCircuit: false };
  if (status === 408 || status === 409 || status === 425 || status >= 500) {
    return { ...base, kind: 'transient', retrySame: true, failover: true, countsForCircuit: true };
  }
  if (status === 400 || status === 413 || status === 422) {
    // invalid request: identical for every provider, return it to the client
    return { ...base, kind: 'client', retrySame: false, failover: false, countsForCircuit: false, message: CONTEXT_RE.test(message) ? message : message };
  }
  return { ...base, kind: 'unknown', retrySame: false, failover: true, countsForCircuit: true };
}

/** Classify a network-level error (no HTTP response). */
export function classifyNetworkError(err: unknown): ClassifiedError {
  const e = err as { code?: string; name?: string; message?: string };
  const code = e?.code ?? e?.name ?? 'ERROR';
  if (code === 'ESSRF' || e?.name === 'SsrfError') {
    return { kind: 'ssrf', status: 502, message: 'Connection blocked by SSRF protection', retrySame: false, failover: true, countsForCircuit: true };
  }
  const timeout = /timeout|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT/i.test(`${code} ${e?.message}`);
  return {
    kind: 'transient',
    status: timeout ? 504 : 502,
    message: timeout ? `Upstream timeout (${code})` : `Upstream connection error (${code})`,
    retrySame: true,
    failover: true,
    countsForCircuit: true
  };
}

export interface OpenAIErrorBody {
  error: { message: string; type: string; code: string | null; param?: string | null };
}

export function openAIError(status: number, message: string, code: string | null = null, type?: string): OpenAIErrorBody {
  const t =
    type ??
    (status === 401 ? 'authentication_error' : status === 403 ? 'permission_error' : status === 404 ? 'not_found_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'api_error' : 'invalid_request_error');
  return { error: { message, type: t, code, param: null } };
}
