/**
 * Semantic version helpers for the self-updater (MAJOR.MINOR.PATCH with an optional -prerelease part).
 * A leading "v" (git tag style) is accepted everywhere.
 */
export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

const RE = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z.-]{1,64}))?(?:\+[0-9A-Za-z.-]{1,64})?$/;

export function parseVersion(v: unknown): SemVer | null {
  if (typeof v !== 'string') return null;
  const m = RE.exec(v.trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : [];
  if (pre.some((p) => p === '')) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
}

/** "v1.2.3" → "1.2.3"; invalid → null. */
export function normalizeVersion(v: unknown): string | null {
  const p = parseVersion(v);
  if (!p) return null;
  return `${p.major}.${p.minor}.${p.patch}${p.pre.length ? `-${p.pre.join('.')}` : ''}`;
}

function comparePre(a: string[], b: string[]): number {
  // a version without prerelease is higher than one with (1.0.0 > 1.0.0-rc.1)
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) {
      const d = Number(a[i]) - Number(b[i]);
      if (d) return d > 0 ? 1 : -1;
    } else if (an !== bn) {
      return an ? -1 : 1; // numeric identifiers sort before alphanumeric ones
    } else if (a[i] !== b[i]) {
      return a[i] > b[i] ? 1 : -1;
    }
  }
  return 0;
}

/** -1 / 0 / 1. Throws on invalid input so callers never silently treat garbage as "older". */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Invalid version: ${!x ? a : b}`);
  for (const k of ['major', 'minor', 'patch'] as const) {
    if (x[k] !== y[k]) return x[k] > y[k] ? 1 : -1;
  }
  return comparePre(x.pre, y.pre);
}

/** True when `candidate` is strictly newer than `current`. Invalid input → false. */
export function isNewer(candidate: string, current: string): boolean {
  try {
    return compareVersions(candidate, current) > 0;
  } catch {
    return false;
  }
}
