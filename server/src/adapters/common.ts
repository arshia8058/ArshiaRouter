import type { Provider } from '../types.js';

/**
 * Per-provider customisation shared by every adapter: custom paths, auth style,
 * extra default body params. Adapters call these helpers so a custom endpoint /
 * auth scheme works the same way for OpenAI-compatible, Anthropic and Custom HTTP.
 */

export type AuthStyle = 'bearer' | 'header' | 'query' | 'none';
export type PathKey = 'chat' | 'models' | 'embeddings';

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
