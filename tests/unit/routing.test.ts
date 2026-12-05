import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../server/src/db/database.js';
import { Store } from '../../server/src/db/store.js';
import { SecretBox } from '../../server/src/security/crypto.js';
import { resolveModel } from '../../server/src/router/resolver.js';
import { planStep, type PlanDeps } from '../../server/src/router/planner.js';
import { CircuitBreakers } from '../../server/src/router/circuit.js';
import { HealthTracker } from '../../server/src/router/health.js';
import { SlidingWindowLimiter } from '../../server/src/security/ratelimit.js';

async function setup() {
  const db = await openDatabase(":memory:");
  const store = new Store(db, new SecretBox(crypto.randomBytes(32)));
  const a = store.createProvider({ name: 'a', adapter: 'openai-compatible', baseUrl: 'https://a.example/v1', priority: 2, weight: 1 });
  const b = store.createProvider({ name: 'b', adapter: 'openai-compatible', baseUrl: 'https://b.example/v1', priority: 1, weight: 1 });
  const c = store.createProvider({ name: 'openrouter', adapter: 'openai-compatible', baseUrl: 'https://c.example/v1' });
  store.createKey(a.id, { label: 'a1', key: 'ka1' });
  store.createKey(a.id, { label: 'a2', key: 'ka2', priority: 50 });
  store.createKey(b.id, { label: 'b1', key: 'kb1' });
  store.createKey(c.id, { label: 'c1', key: 'kc1' });
  store.createModel({ providerId: a.id, upstreamId: 'm1', priceInput: 5, priceOutput: 5 });
  store.createModel({ providerId: b.id, upstreamId: 'm1', priceInput: 1, priceOutput: 1 });
  store.createModel({ providerId: c.id, upstreamId: 'meta/llama-3' });
  store.createModel({ providerId: a.id, upstreamId: 'm2', fallbackModel: 'm1' });
  store.createModel({ providerId: a.id, upstreamId: 'vision-less', caps: { vision: false } });
  store.createAlias({ name: 'gpt-6', targets: ['a/m2', 'b/m1'] });
  store.createAlias({ name: 'loop', targets: ['loop', 'b/m1'] });
  return { db, store, a, b, c };
}

function deps(store: Store, over: Partial<PlanDeps> = {}): PlanDeps {
  const cfg = { failureThreshold: 1, openMs: 10_000, maxOpenMs: 60_000, halfOpenProbes: 1 };
  return {
    snap: store.snapshot(),
    circuits: new CircuitBreakers(() => cfg),
    health: new HealthTracker(),
    limiter: new SlidingWindowLimiter(),
    cooldowns: new Map(),
    rrCounters: new Map(),
    defaultStrategy: 'priority',
    skipCapabilityMismatch: true,
    ...over
  };
}

const F = { endpoint: 'chat' as const, stream: false, tools: false, vision: false };

describe('resolver', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup();
  });

  it('bare model resolves across all providers serving it', () => {
    const r = resolveModel('m1', s.store.snapshot(), { modelFallback: true });
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0].entries.map((e) => e.provider.name).sort()).toEqual(['a', 'b']);
  });

  it('prefixed model is pinned to the provider; unknown model on known provider passes through', () => {
    const r = resolveModel('b/m1', s.store.snapshot(), { modelFallback: true });
    expect(r.steps[0].source).toBe('pinned');
    expect(r.steps[0].entries.map((e) => e.provider.name)).toEqual(['b']);
    const v = resolveModel('b/brand-new', s.store.snapshot(), { modelFallback: true });
    expect(v.steps[0].entries[0].virtual).toBe(true);
  });

  it('model ids with slashes match before provider prefixes', () => {
    const r = resolveModel('meta/llama-3', s.store.snapshot(), { modelFallback: true });
    expect(r.steps[0].entries[0].provider.name).toBe('openrouter');
    const p = resolveModel('openrouter/meta/llama-3', s.store.snapshot(), { modelFallback: true });
    expect(p.steps[0].entries[0].model.upstreamId).toBe('meta/llama-3');
  });

  it('alias expands targets in order and appends model fallbacks', () => {
    const r = resolveModel('gpt-6', s.store.snapshot(), { modelFallback: true });
    expect(r.steps.map((x) => x.label)).toEqual(['a/m2', 'b/m1', 'm1']);
    expect(r.steps[2].source).toBe('fallback');
    // b/m1 already used, so fallback step only adds a/m1
    expect(r.steps[2].entries.map((e) => e.provider.name)).toEqual(['a']);
    const nf = resolveModel('gpt-6', s.store.snapshot(), { modelFallback: false });
    expect(nf.steps).toHaveLength(2);
  });

  it('self-referencing aliases do not loop', () => {
    const r = resolveModel('loop', s.store.snapshot(), { modelFallback: true });
    expect(r.steps.map((x) => x.label)).toEqual(['b/m1']);
  });

  it('unknown model is notFound', () => {
    expect(resolveModel('nope', s.store.snapshot(), { modelFallback: true }).notFound).toBe(true);
  });
});

describe('planner strategies', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup();
  });
  const step = (st: Store, model = 'm1') => resolveModel(model, st.snapshot(), { modelFallback: false }).steps[0];

  it('priority orders by provider then key priority', () => {
    const c = planStep(step(s.store), 0, F, deps(s.store), []);
    expect(c.map((x) => `${x.provider.name}:${x.key?.label}`)).toEqual(['b:b1', 'a:a2', 'a:a1']);
  });

  it('cost orders cheapest first', () => {
    const c = planStep(step(s.store), 0, F, deps(s.store, { defaultStrategy: 'cost' }), []);
    expect(c[0].provider.name).toBe('b');
  });

  it('round robin rotates the start', () => {
    const d = deps(s.store, { defaultStrategy: 'round_robin' });
    const firsts = [0, 1, 2].map(() => planStep(step(s.store), 0, F, d, [])[0].key?.label);
    expect(new Set(firsts).size).toBe(3);
  });

  it('weighted favours heavier candidates statistically', () => {
    const st = s.store;
    const keyB = st.listKeys(s.b.id)[0];
    st.updateKey(keyB.id, { label: 'b1', weight: 50 });
    const d = deps(st, { defaultStrategy: 'weighted', snap: st.snapshot() });
    let bFirst = 0;
    for (let i = 0; i < 300; i++) if (planStep(step(st), 0, F, d, [])[0].provider.name === 'b') bFirst++;
    expect(bFirst).toBeGreaterThan(200);
  });

  it('least latency and health use tracked stats', () => {
    const d = deps(s.store, { defaultStrategy: 'least_latency' });
    const keys = s.store.listKeys();
    const kb1 = keys.find((k) => k.label === 'b1')!;
    const ka1 = keys.find((k) => k.label === 'a1')!;
    const ka2 = keys.find((k) => k.label === 'a2')!;
    d.health.ok(kb1.id, 900);
    d.health.ok(ka2.id, 500);
    d.health.ok(ka1.id, 50);
    expect(planStep(step(s.store), 0, F, d, [])[0].key?.label).toBe('a1');
    d.defaultStrategy = 'health';
    for (let i = 0; i < 5; i++) d.health.fail(ka1.id);
    expect(planStep(step(s.store), 0, F, d, [])[0].key?.label).not.toBe('a1');
  });

  it('filters disabled, open-circuit, cooled-down and rpm-limited candidates with reasons', () => {
    const st = s.store;
    const keys = st.listKeys();
    const ka1 = keys.find((k) => k.label === 'a1')!;
    const ka2 = keys.find((k) => k.label === 'a2')!;
    st.updateKey(ka2.id, { label: 'a2', enabled: false });
    st.updateProvider(s.b.id, { rpmLimit: 1 });
    const d = deps(st, { snap: st.snapshot() });
    d.limiter.hit(`p${s.b.id}`);
    d.circuits.failure(`k${ka1.id}`, 'x');
    const skipped: any[] = [];
    const c = planStep(step(st), 0, F, d, skipped);
    expect(c).toHaveLength(0);
    expect(skipped.map((x) => x.reason).join('|')).toMatch(/Circuit/);
    expect(skipped.map((x) => x.reason).join('|')).toMatch(/غیرفعال/);
    expect(skipped.map((x) => x.reason).join('|')).toMatch(/دقیقه/);
  });

  it('skips models without required capabilities', () => {
    const skipped: any[] = [];
    const c = planStep(step(s.store, 'vision-less'), 0, { ...F, vision: true }, deps(s.store), skipped);
    expect(c).toHaveLength(0);
    expect(skipped[0].reason).toContain('Vision');
  });
});

describe('error classification: retry hints in 402/429 bodies (v1.1)', () => {
  it('treats "free limit … retry after Ns" as a short rate limit, keeps real quota errors as quota', async () => {
    const { classifyHttpError, retryHintMs } = await import('../../server/src/router/errors.js');
    expect(retryHintMs('Retry after 28s, or get a key')).toBe(28_000);
    expect(retryHintMs('please try again in 1.5 seconds')).toBe(1500);
    expect(retryHintMs('retry in 2 minutes')).toBe(120_000);
    const free = classifyHttpError(402, JSON.stringify({ error: { message: 'Free limit reached: 1 reply every 45 seconds per IP. Retry after 28s' } }));
    expect(free.kind).toBe('rate_limit');
    expect(free.retryAfterMs).toBe(28_000);
    expect(classifyHttpError(402, JSON.stringify({ error: { message: 'Payment required' } })).kind).toBe('quota');
    expect(classifyHttpError(429, JSON.stringify({ error: { message: 'You exceeded your current quota, retry after 20s' } })).kind).toBe('quota');
  });
});
