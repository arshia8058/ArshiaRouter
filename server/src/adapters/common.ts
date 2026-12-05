import type { Provider } from '../types.js';

/**
 * Per-provider customisation shared by every adapter: custom paths, auth style,
 * extra default body params. Adapters call these helpers so a custom endpoint /
 * auth scheme works the same way for OpenAI-compatible, Anthropic and Custom HTTP.
 */

export type AuthStyle = 'bearer' | 'header' | 'query' | 'none';
export type PathKey = 'chat' | 'models' | 'embeddings' | 'responses';

/** Resolve the effective auth style for a provider; `fallback` is the adapter's native style. */
export function authStyleOf(provider: Provider, fallback: AuthStyle | 'x-api-key'): AuthStyle | 'x-api-key' {
  return (provider.options?.authStyle as AuthStyle | undefined) ?? fallback;
}

/** Headers + query params that carry the API key. */
export function applyAuth(provider: Provider, apiKey: string, fallback: AuthStyle | 'x-api-key'): { headers: Record<string, string>; query: Record<string, string> } {
  const headers: Record<string, string> = {};
  const query: Record<string, string> = {};
  if (!apiKey) return { headers, query };
  const style = authStyleOf(provider, fallback);
  const o = provider.options ?? {};
  if (style === 'bearer') headers['authorization'] = `Bearer ${apiKey}`;
  else if (style === 'x-api-key') headers['x-api-key'] = apiKey;
  else if (style === 'header') headers[(o.authHeaderName || 'x-api-key').toLowerCase()] = `${o.authPrefix ?? ''}${apiKey}`;
  else if (style === 'query') query[o.authQueryParam || 'key'] = apiKey;
  return { headers, query };
}

/** Lower-case the user's custom headers so they merge predictably with adapter headers. */
export function customHeaders(provider: Provider): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(provider.headers ?? {})) out[k.toLowerCase()] = v;
  return out;
}

/** Build the final URL: base URL + (custom or default) path, `{{model}}` substituted, query appended. */
export function buildUrl(provider: Provider, key: PathKey | null, defaultPath: string, query: Record<string, string> = {}, model?: string): string {
  const custom = key ? provider.options?.paths?.[key] : undefined;
  let path = typeof custom === 'string' && custom.trim() ? custom.trim() : defaultPath;
  if (model !== undefined) path = path.replace(/\{\{\s*model\s*\}\}/g, encodeURIComponent(model));
  if (path && !path.startsWith('/') && !path.startsWith('?')) path = `/${path}`;
  const url = new URL(provider.baseUrl + path);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.toString();
}

/** Merge the provider's extra default body params: values sent by the client win. */
export function withExtraBody(body: Record<string, any>, provider: Provider): Record<string, any> {
  const extra = provider.options?.extraBody;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return body;
  const out: Record<string, any> = { ...extra };
  for (const [k, v] of Object.entries(body)) if (v !== undefined) out[k] = v;
  return out;
}

/** Request fields only OpenRouter understands; strict OpenAI-compatible servers answer 400 to them. */
export const OPENROUTER_ONLY_FIELDS = ['provider', 'transforms', 'route', 'plugins'] as const;
/** Fields never removed by automatic parameter learning (removing them would change the request's meaning). */
const PROTECTED_FIELDS = new Set(['model', 'messages', 'input', 'prompt', 'tools', 'functions', 'stream', 'instructions', 'system', 'contents']);

function isOpenRouter(provider: Provider): boolean {
  try {
    const h = new URL(provider.baseUrl).hostname.toLowerCase();
    return h === 'openrouter.ai' || h.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/**
 * Per-provider parameter compatibility, applied after the client body and `extraBody` defaults are merged:
 *  1. OpenRouter-only routing fields are dropped for every other upstream (unless `forwardOpenRouterFields`)
 *  2. `dropParams` (configured) and `learned` (params this provider/model rejected earlier) are removed
 *  3. `paramOverrides` are forced (a `null` value removes the field)
 */
export function applyParamPolicy(body: Record<string, any>, provider: Provider, learned?: Iterable<string>): Record<string, any> {
  const o = provider.options ?? {};
  if (!o.forwardOpenRouterFields && !isOpenRouter(provider)) {
    for (const f of OPENROUTER_ONLY_FIELDS) delete body[f];
    if (Array.isArray(body.models)) delete body.models;
    if (body.usage && typeof body.usage === 'object' && !Array.isArray(body.usage)) delete body.usage;
  }
  for (const f of o.dropParams ?? []) if (!PROTECTED_FIELDS.has(f) || f === 'stream') delete body[f];
  if (learned) for (const f of learned) if (!PROTECTED_FIELDS.has(f)) delete body[f];
  const ov = o.paramOverrides;
  if (ov && typeof ov === 'object' && !Array.isArray(ov)) {
    for (const [k, v] of Object.entries(ov)) {
      if (k === 'model' || k === 'messages') continue;
      if (v === null) delete body[k];
      else body[k] = v;
    }
  }
  return body;
}

const REJECT_WORDS = /(unrecognized|unrecognised|unknown|unsupported|not supported|isn't supported|is not allowed|not permitted|extra inputs|extra_forbidden|additional propert|unexpected|invalid (?:request )?(?:argument|parameter|field|param)|unknown field|no such field|cannot be used|does not support)/i;

/**
 * Top-level request fields that an upstream 400/422 says it rejects ("Unrecognized request argument
 * supplied: reasoning_effort", pydantic `{"loc":["body","reasoning_effort"],"msg":"Extra inputs are not
 * permitted"}`, "Unknown parameter: 'parallel_tool_calls'", "property 'store' is unsupported", …).
 * Only fields present in the request and not protected are returned, so a retry without them is safe.
 */
export function rejectedParams(errorText: string, body: Record<string, any> | undefined, already: Set<string> = new Set()): string[] {
  if (!body || !errorText || !REJECT_WORDS.test(errorText)) return [];
  const out: string[] = [];
  for (const key of Object.keys(body)) {
    if (PROTECTED_FIELDS.has(key) || already.has(key)) continue;
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[\\s'"\`:,\\[(./])${esc}($|[\\s'"\`:,\\])./])`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(errorText))) {
      const around = errorText.slice(Math.max(0, m.index - 100), m.index + key.length + 100);
      if (REJECT_WORDS.test(around)) {
        out.push(key);
        break;
      }
    }
  }
  return out;
}

/** Validate a custom path: relative only (no scheme/host), no traversal, printable. */
export function validatePath(p: string): string | null {
  if (!p) return null;
  if (p.length > 300) return 'مسیر بیش از حد طولانی است';
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('//')) return 'مسیر باید نسبی باشد (مثل /v1/chat)، نه آدرس کامل';
  if (/(^|\/)\.\.(\/|$)/.test(p)) return 'مسیر نباید شامل .. باشد';
  if (/[\s\\#]/.test(p) || /[\u0000-\u001f]/.test(p)) return 'مسیر شامل کاراکتر نامعتبر است';
  return null;
}

const SECRET_NAME = /(auth|key|token|secret|passw|cookie|signature|session|credential)/i;

/** Header values that look secret are masked in API responses (they are always encrypted at rest). */
export function isSecretHeader(name: string, value: string): boolean {
  if (SECRET_NAME.test(name)) return true;
  const v = value.trim();
  if (/^(bearer|basic|token)\s+/i.test(v)) return true;
  return v.length >= 24 && !/\s/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v);
}

export const MASK_PREFIX = '••••';

export function maskValue(v: string): string {
  return v.length <= 8 ? MASK_PREFIX : `${MASK_PREFIX}${v.slice(-4)}`;
}
