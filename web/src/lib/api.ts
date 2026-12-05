export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string | null) {
    super(message);
  }
}

/**
 * Mount point of the app (e.g. "/router" when served under a sub-URL, "" at the domain root).
 * The server injects it into index.html as <meta name="arshia-base">.
 */
export const BASE: string = (() => {
  const meta = typeof document !== 'undefined' ? document.querySelector('meta[name="arshia-base"]')?.getAttribute('content') : null;
  return (meta ?? '/').replace(/\/+$/, '');
})();

/** Prefix an absolute app path ("/api/...") with the mount point. */
export const withBase = (url: string) => (url.startsWith('/') ? BASE + url : url);

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener) {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export async function api<T = any>(method: string, url: string, body?: unknown, opts: { signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') headers['x-arshia-csrf'] = '1';
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(withBase(url), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: opts.signal
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'ارتباط با سرور برقرار نشد');
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && url.startsWith('/api/admin')) unauthorizedListeners.forEach((l) => l());
    const msg = (data && (data.error?.message ?? data.error)) || `خطای ${res.status}`;
    throw new ApiError(res.status, typeof msg === 'string' ? msg : JSON.stringify(msg), data?.code ?? null);
  }
  return data as T;
}

export const get = <T = any>(url: string, signal?: AbortSignal) => api<T>('GET', url, undefined, { signal });
export const post = <T = any>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const put = <T = any>(url: string, body?: unknown) => api<T>('PUT', url, body ?? {});
export const del = <T = any>(url: string) => api<T>('DELETE', url);
