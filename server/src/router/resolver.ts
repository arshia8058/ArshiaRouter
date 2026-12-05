import type { CatalogSnapshot } from '../db/store.js';
import type { Combo, Model, Provider } from '../types.js';
import type { Strategy } from '../services/settings.js';
import { STRATEGIES } from '../services/settings.js';

export interface StepEntry {
  provider: Provider;
  model: Model;
  /** Model not registered in the catalog; passed through to a pinned provider. */
  virtual: boolean;
}

export interface Step {
  label: string;
  source: 'alias' | 'pinned' | 'direct' | 'fallback' | 'combo';
  /** For combo steps: index of the combo target this step came from (0 = primary). */
  comboIndex?: number;
  strategy?: Strategy;
  entries: StepEntry[];
}

export interface Resolution {
  steps: Step[];
  /** True when no rule matched the requested model at all. */
  notFound: boolean;
  /** Set when the requested name is an enabled combo. */
  combo?: Combo;
}

const MAX_DEPTH = 6;

function virtualModel(provider: Provider, upstreamId: string): Model {
  return {
    id: 0,
    providerId: provider.id,
    upstreamId,
    displayName: null,
    category: 'chat',
    enabled: true,
    priority: 100,
    weight: 1,
    caps: {},
    priceInput: null,
    priceOutput: null,
    contextLength: null,
    fallbackModel: null,
    source: 'manual',
    createdAt: 0,
    updatedAt: 0
  };
}

export function publicModelName(provider: Provider, model: Model): string {
  return `${provider.name}/${model.upstreamId}`;
}

/**
 * Resolve a requested model name into ordered routing steps:
 *  1. enabled alias (targets in order, each expanded recursively)
 *  2. `provider/model` where the provider has that model registered (pinned)
 *  3. bare model id / display name across all providers (same name on many providers)
 *  4. `provider/anything` passthrough to an existing provider (pinned, virtual model)
 * Then model-level fallback chains are appended (when enabled).
 */
export interface UnknownModelPolicy {
  mode: 'all' | 'provider' | 'reject';
  provider?: string;
}

export function resolveModel(
  name: string,
  snap: CatalogSnapshot,
  opts: { modelFallback: boolean; unknownModel?: UnknownModelPolicy }
): Resolution {
  const visited = new Set<string>();
  const steps: Step[] = [];
  const fallbackQueue: string[] = [];

  const expand = (target: string, source: Step['source'], depth: number, strategy?: Strategy): boolean => {
    if (depth > MAX_DEPTH) return false;
    const t = target.trim();
    if (!t) return false;

    const alias = snap.aliases.find((a) => a.enabled && a.name === t);
    if (alias && !visited.has(`alias:${t}`)) {
      visited.add(`alias:${t}`);
      const strat = alias.strategy && (STRATEGIES as readonly string[]).includes(alias.strategy) ? (alias.strategy as Strategy) : strategy;
      let any = false;
      for (const sub of alias.targets) any = expand(sub, source === 'fallback' ? 'fallback' : 'alias', depth + 1, strat) || any;
      return any;
    }

    const slash = t.indexOf('/');
    const prefixProvider = slash > 0 ? snap.providerByName.get(t.slice(0, slash).toLowerCase()) : undefined;
    const prefixModelId = slash > 0 ? t.slice(slash + 1) : '';

    // 2. pinned provider with registered model
    if (prefixProvider) {
      const models = snap.models.filter((m) => m.providerId === prefixProvider.id && (m.upstreamId === prefixModelId || m.displayName === prefixModelId));
      if (models.length) {
        return addStep(`${prefixProvider.name}/${prefixModelId}`, source === 'direct' ? 'pinned' : source, models.map((m) => ({ provider: prefixProvider, model: m, virtual: false })), strategy);
      }
    }

    // 3. bare id across providers
    const bare = snap.models.filter((m) => m.upstreamId === t || m.displayName === t);
    if (bare.length) {
      const entries: StepEntry[] = [];
      for (const m of bare) {
        const p = snap.providerById.get(m.providerId);
        if (p) entries.push({ provider: p, model: m, virtual: false });
      }
      return addStep(t, source, entries, strategy);
    }

    // 4. passthrough for pinned provider
    if (prefixProvider && prefixModelId) {
      return addStep(t, source === 'direct' ? 'pinned' : source, [{ provider: prefixProvider, model: virtualModel(prefixProvider, prefixModelId), virtual: true }], strategy);
    }

    // 5. bare provider name (or `provider/`) -> that provider's default model
    const bareProvider = slash < 0 ? snap.providerByName.get(t.toLowerCase()) : slash === t.length - 1 ? prefixProvider : undefined;
    const dm = bareProvider?.options?.defaultModel?.trim();
    if (bareProvider && dm && !visited.has(`default:${bareProvider.id}`)) {
      visited.add(`default:${bareProvider.id}`);
      return expand(`${bareProvider.name}/${dm}`, source, depth + 1, strategy);
    }
    return false;
  };

  const addStep = (label: string, source: Step['source'], entries: StepEntry[], strategy?: Strategy): boolean => {
    const fresh = entries.filter((e) => {
      const k = `m:${e.provider.id}:${e.model.upstreamId}`;
      if (visited.has(k)) return false;
      visited.add(k);
      return true;
    });
    if (!fresh.length) return entries.length > 0;
    steps.push({ label, source, strategy, entries: fresh });
    if (opts.modelFallback && source !== 'combo') for (const e of fresh) if (e.model.fallbackModel) fallbackQueue.push(e.model.fallbackModel);
    return true;
  };

  // Combo: ordered targets (primary first), each its own step, strict priority order, no implicit model fallbacks.
  const combo = snap.combos.find((c) => c.enabled && c.name === name.trim());
  if (combo) {
    let any = false;
    combo.models.forEach((target, i) => {
      const before = steps.length;
      any = expand(target, 'combo', 1, 'priority') || any;
      for (let j = before; j < steps.length; j++) {
        steps[j].comboIndex = i;
        steps[j].source = 'combo';
        steps[j].strategy = 'priority';
      }
    });
    return { steps, notFound: !any, combo };
  }

  let found = expand(name, 'direct', 0);
  // 6. unregistered bare id (manual model in a client): forward it unchanged instead of rejecting it
  const policy = opts.unknownModel ?? { mode: 'reject' };
  const bareName = name.trim();
  const reserved = snap.combos.some((c) => c.name === bareName) || snap.aliases.some((a) => a.name === bareName); // disabled combo/alias stays unavailable
  if (!found && bareName && policy.mode !== 'reject' && !reserved) {
    const targets =
      policy.mode === 'provider'
        ? [snap.providerByName.get((policy.provider ?? '').toLowerCase())].filter((p): p is Provider => !!p && p.enabled)
        : snap.providers.filter((p) => p.enabled).sort((a, b) => a.priority - b.priority || a.id - b.id);
    if (targets.length) found = addStep(bareName, 'direct', targets.map((p) => ({ provider: p, model: virtualModel(p, bareName), virtual: true })), 'priority');
  }
  let guard = 0;
  while (fallbackQueue.length && guard++ < 20) {
    const fb = fallbackQueue.shift()!;
    expand(fb, 'fallback', 1);
  }
  return { steps, notFound: !found };
}
