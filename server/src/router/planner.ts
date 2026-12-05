import type { CatalogSnapshot } from '../db/store.js';
import type { Model, Provider, ProviderKey } from '../types.js';
import type { Step } from './resolver.js';
import type { Strategy } from '../services/settings.js';
import type { CircuitBreakers } from './circuit.js';
import type { HealthTracker } from './health.js';
import type { SlidingWindowLimiter } from '../security/ratelimit.js';
import { getAdapter } from '../adapters/registry.js';
import type { Endpoint } from '../adapters/types.js';

export interface Candidate {
  provider: Provider;
  model: Model;
  key: ProviderKey | null;
  /** Circuit breaker id. */
  circuitId: string;
  /** Health tracker id. */
  healthId: number;
  stepIndex: number;
  virtual: boolean;
}

export interface SkippedCandidate {
  provider: string;
  model: string;
  key: string | null;
  reason: string;
}

export interface RequestFeatures {
  endpoint: Endpoint;
  stream: boolean;
  tools: boolean;
  vision: boolean;
}

export interface PlanDeps {
  snap: CatalogSnapshot;
  circuits: CircuitBreakers;
  health: HealthTracker;
  limiter: SlidingWindowLimiter;
  cooldowns: Map<number, number>;
  rrCounters: Map<string, number>;
  defaultStrategy: Strategy;
  skipCapabilityMismatch: boolean;
  now?: number;
  /** Whether to advance round-robin counters (false for previews). */
  commit?: boolean;
}

export function circuitIdFor(provider: Provider, key: ProviderKey | null): string {
  return key ? `k${key.id}` : `p${provider.id}`;
}

export function healthIdFor(provider: Provider, key: ProviderKey | null): number {
  return key ? key.id : -provider.id;
}

function capabilityProblem(model: Model, f: RequestFeatures): string | null {
  const c = model.caps ?? {};
  if (f.stream && c.streaming === false) return 'مدل از Streaming پشتیبانی نمی‌کند';
  if (f.tools && c.tools === false) return 'مدل از Tools پشتیبانی نمی‌کند';
  if (f.vision && c.vision === false) return 'مدل از Vision پشتیبانی نمی‌کند';
  return null;
}

/** Expand a step into concrete (provider, model, key) candidates, filtered and ordered by strategy. */
export function planStep(step: Step, stepIndex: number, f: RequestFeatures, deps: PlanDeps, skipped: SkippedCandidate[]): Candidate[] {
  const now = deps.now ?? Date.now();
  const out: Candidate[] = [];
  for (const { provider, model, virtual } of step.entries) {
    const label = { provider: provider.name, model: model.upstreamId };
    if (!provider.enabled) {
      skipped.push({ ...label, key: null, reason: 'Provider غیرفعال است' });
      continue;
    }
    if (!model.enabled) {
      skipped.push({ ...label, key: null, reason: 'مدل غیرفعال است' });
      continue;
    }
    const adapter = getAdapter(provider.adapter);
    if (!adapter) {
      skipped.push({ ...label, key: null, reason: `Adapter ناشناخته: ${provider.adapter}` });
      continue;
    }
    if (!adapter.supports.includes(f.endpoint)) {
      skipped.push({ ...label, key: null, reason: `Adapter از ${f.endpoint} پشتیبانی نمی‌کند` });
      continue;
    }
    if (deps.skipCapabilityMismatch) {
      const prob = capabilityProblem(model, f);
      if (prob) {
        skipped.push({ ...label, key: null, reason: prob });
        continue;
      }
    }
    if (provider.rpmLimit > 0 && deps.limiter.count(`p${provider.id}`, now) >= provider.rpmLimit) {
      skipped.push({ ...label, key: null, reason: 'سقف درخواست در دقیقهٔ Provider پر شده است' });
      continue;
    }
    const keys = deps.snap.keys.filter((k) => k.providerId === provider.id);
    const pool: Array<ProviderKey | null> = keys.length ? keys : adapter.requiresKey ? [] : [null];
    if (!pool.length) {
      skipped.push({ ...label, key: null, reason: 'هیچ API Key برای Provider ثبت نشده است' });
      continue;
    }
    for (const key of pool) {
      const keyLabel = key ? key.label : null;
      if (key && !key.enabled) {
        skipped.push({ ...label, key: keyLabel, reason: 'کلید غیرفعال است' });
        continue;
      }
      const cid = circuitIdFor(provider, key);
      if (!deps.circuits.canAttempt(cid, now)) {
        skipped.push({ ...label, key: keyLabel, reason: 'Circuit Breaker باز است (Provider ناسالم)' });
        continue;
      }
      const hid = healthIdFor(provider, key);
      const cd = deps.cooldowns.get(hid);
      if (cd && cd > now) {
        skipped.push({ ...label, key: keyLabel, reason: `در حالت استراحت تا ${new Date(cd).toISOString()} (Rate limit/Quota)` });
        continue;
      }
      if (key && key.rpmLimit > 0 && deps.limiter.count(`k${key.id}`, now) >= key.rpmLimit) {
        skipped.push({ ...label, key: keyLabel, reason: 'سقف درخواست در دقیقهٔ کلید پر شده است' });
        continue;
      }
      out.push({ provider, model, key, circuitId: cid, healthId: hid, stepIndex, virtual });
    }
  }
  return order(out, step.strategy ?? deps.defaultStrategy, `${stepIndex}:${step.label}`, deps);
}

function prio(c: Candidate): [number, number, number] {
  return [c.provider.priority, c.model.priority, c.key?.priority ?? 100];
}

function cmpPrio(a: Candidate, b: Candidate): number {
  const pa = prio(a);
  const pb = prio(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return (a.key?.id ?? 0) - (b.key?.id ?? 0) || a.provider.id - b.provider.id;
}

function weightOf(c: Candidate): number {
  return Math.max(0.0001, c.provider.weight * c.model.weight * (c.key?.weight ?? 1));
}

function costOf(c: Candidate): number {
  const i = c.model.priceInput;
  const o = c.model.priceOutput;
  if (i == null && o == null) return Number.POSITIVE_INFINITY;
  return (i ?? 0) + (o ?? 0);
}

export function order(list: Candidate[], strategy: Strategy, rrKey: string, deps: PlanDeps): Candidate[] {
  const arr = [...list];
  // half-open candidates are ordered normally: a real request acts as the probe (bounded by halfOpenProbes)
  switch (strategy) {
    case 'round_robin': {
      arr.sort(cmpPrio);
      if (arr.length > 1) {
        const n = deps.rrCounters.get(rrKey) ?? 0;
        if (deps.commit !== false) deps.rrCounters.set(rrKey, n + 1);
        const off = n % arr.length;
        const rotated = [...arr.slice(off), ...arr.slice(0, off)];
        return rotated;
      }
      return arr;
    }
    case 'weighted': {
      // Efraimidis–Spirakis weighted random permutation
      const keyed = arr.map((c) => ({ c, k: Math.pow(Math.random(), 1 / weightOf(c)) }));
      keyed.sort((a, b) => b.k - a.k);
      return keyed.map((x) => x.c);
    }
    case 'least_latency': {
      return arr.sort((a, b) => {
        const la = deps.health.get(a.healthId);
        const lb = deps.health.get(b.healthId);
        const va = la.ttfbEwma ?? la.latencyEwma ?? 0;
        const vb = lb.ttfbEwma ?? lb.latencyEwma ?? 0;
        return va - vb || cmpPrio(a, b);
      });
    }
    case 'cost': {
      return arr.sort((a, b) => costOf(a) - costOf(b) || cmpPrio(a, b));
    }
    case 'health': {
      return arr.sort((a, b) => deps.health.score(b.healthId) - deps.health.score(a.healthId) || cmpPrio(a, b));
    }
    case 'priority':
    default:
      return arr.sort(cmpPrio);
  }
}
