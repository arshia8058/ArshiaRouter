import { useCallback, useEffect, useRef, useState } from 'react';
import { get } from './api';

/**
 * Fetch JSON with optional polling. Keeps the previous data on network errors
 * (like the Amyrax panel) so the screen does not go blank during short outages.
 */
export function useApi<T>(url: string | null, opts: { interval?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(!!url);
  const ctrl = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!url) return;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    try {
      const d = await get<T>(url, c.signal);
      if (!c.signal.aborted) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      if (!c.signal.aborted) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    setLoading(!!url);
    load();
    return () => ctrl.current?.abort();
  }, [load, url]);

  useEffect(() => {
    if (!opts.interval || !url) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, opts.interval);
    return () => clearInterval(t);
  }, [opts.interval, load, url]);

  return { data, error, loading, reload: load, setData };
}

export function useHashRoute(): [string, (r: string) => void] {
  const read = () => (window.location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route, (r: string) => (window.location.hash = `#/${r}`)];
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
