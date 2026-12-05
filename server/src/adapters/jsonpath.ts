/**
 * Tiny, safe JSON path evaluator (no eval). Supports `a.b.c`, `a[0].b`, `a.0.b`, `$.a`,
 * `a["key with.dot"]` and a `[*]` wildcard (collects all elements). Prototype keys are refused.
 */

export type PathToken = string | number | '*';

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

export function parsePath(path: string): PathToken[] {
  let p = path.trim();
  if (p === '' || p === '$') return [];
  if (p.startsWith('$')) p = p.slice(1);
  const tokens: PathToken[] = [];
  const re = /\.?([^.[\]]+)|\[(\d+)\]|\[\*\]|\["([^"]*)"\]|\['([^']*)'\]/gy;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(p)) !== null) {
    if (m.index !== last) throw new Error(`مسیر نامعتبر: ${path}`);
    last = re.lastIndex;
    if (m[0] === '[*]' || m[1] === '*') tokens.push('*');
    else if (m[2] !== undefined) tokens.push(Number(m[2]));
    else if (m[3] !== undefined || m[4] !== undefined) tokens.push(m[3] ?? m[4]);
    else {
      const t = m[1];
      tokens.push(/^\d+$/.test(t) ? Number(t) : t);
    }
  }
  if (last !== p.length) throw new Error(`مسیر نامعتبر: ${path}`);
  if (tokens.length > 32) throw new Error('مسیر بیش از حد عمیق است');
  for (const t of tokens) if (typeof t === 'string' && FORBIDDEN.has(t)) throw new Error(`کلید غیرمجاز در مسیر: ${t}`);
  return tokens;
}

function step(values: any[], t: PathToken): any[] {
  const out: any[] = [];
  for (const v of values) {
    if (v === null || typeof v !== 'object') continue;
    if (t === '*') {
      if (Array.isArray(v)) out.push(...v);
      else out.push(...Object.values(v));
    } else if (typeof t === 'number') {
      if (Array.isArray(v) && t < v.length) out.push(v[t]);
      else if (!Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, String(t))) out.push(v[String(t)]);
    } else if (Object.prototype.hasOwnProperty.call(v, t)) out.push(v[t]);
  }
  return out;
}

/** Evaluate a path. Without a wildcard returns the single value (or undefined); with one returns an array. */
export function getPath(obj: any, path: string | undefined | null): any {
  if (!path) return undefined;
  const tokens = parsePath(path);
  let values = [obj];
  for (const t of tokens) values = step(values, t);
  if (tokens.includes('*')) return values;
  return values[0];
}

export function validatePathExpr(path: string | undefined | null): string | null {
  if (!path) return null;
  try {
    parsePath(path);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
