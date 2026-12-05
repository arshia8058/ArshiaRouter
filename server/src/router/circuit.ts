export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitConfig {
  failureThreshold: number;
  openMs: number;
  maxOpenMs: number;
  halfOpenProbes: number;
}

interface Entry {
  state: CircuitState;
  failures: number;
  openedAt: number;
  openUntil: number;
  currentOpenMs: number;
  probesInFlight: number;
  lastFailure?: string;
  trips: number;
}

export interface CircuitSnapshot {
  id: string;
  state: CircuitState;
  failures: number;
  openUntil: number | null;
  lastFailure?: string;
  trips: number;
}

/** Circuit breaker registry keyed by an arbitrary id (we use provider-key ids). */
export class CircuitBreakers {
  private entries = new Map<string, Entry>();
  constructor(private config: () => CircuitConfig, private onChange?: (id: string, from: CircuitState, to: CircuitState, reason?: string) => void) {}

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      e = { state: 'closed', failures: 0, openedAt: 0, openUntil: 0, currentOpenMs: 0, probesInFlight: 0, trips: 0 };
      this.entries.set(id, e);
    }
    return e;
  }

  private transition(id: string, e: Entry, to: CircuitState, reason?: string) {
    if (e.state === to) return;
    const from = e.state;
    e.state = to;
    this.onChange?.(id, from, to, reason);
  }

  /** Current state, promoting open → half_open when the cool-down elapsed. */
  state(id: string, now = Date.now()): CircuitState {
    const e = this.entries.get(id);
    if (!e) return 'closed';
    if (e.state === 'open' && now >= e.openUntil) {
      this.transition(id, e, 'half_open');
      e.probesInFlight = 0;
    }
    return e.state;
  }

  /** Whether a request may be sent now (doesn't reserve a probe). */
  canAttempt(id: string, now = Date.now()): boolean {
    const s = this.state(id, now);
    if (s === 'closed') return true;
    if (s === 'open') return false;
    return this.entry(id).probesInFlight < this.config().halfOpenProbes;
  }

  /** Reserve the attempt (half-open probe accounting). */
  begin(id: string): void {
    const e = this.entries.get(id);
    if (e && e.state === 'half_open') e.probesInFlight++;
  }

  success(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.failures = 0;
    e.probesInFlight = 0;
    e.currentOpenMs = 0;
    this.transition(id, e, 'closed', 'success');
  }

  failure(id: string, reason?: string, now = Date.now()): void {
    const cfg = this.config();
    const e = this.entry(id);
    e.lastFailure = reason;
    if (e.state === 'half_open') {
      e.probesInFlight = Math.max(0, e.probesInFlight - 1);
      e.currentOpenMs = Math.min(cfg.maxOpenMs, Math.max(cfg.openMs, e.currentOpenMs * 2));
      this.open(id, e, now, reason);
      return;
    }
    e.failures++;
    if (e.failures >= cfg.failureThreshold && e.state === 'closed') {
      e.currentOpenMs = cfg.openMs;
      this.open(id, e, now, reason);
    }
  }

  /** Release a half-open probe reservation without verdict (e.g. client error). */
  release(id: string): void {
    const e = this.entries.get(id);
    if (e && e.state === 'half_open') e.probesInFlight = Math.max(0, e.probesInFlight - 1);
  }

  /** Force-open (e.g. auth failure) for a given duration. */
  trip(id: string, ms: number, reason?: string, now = Date.now()): void {
    const e = this.entry(id);
    e.currentOpenMs = ms;
    e.lastFailure = reason;
    this.open(id, e, now, reason);
  }

  private open(id: string, e: Entry, now: number, reason?: string) {
    e.openedAt = now;
    e.openUntil = now + (e.currentOpenMs || this.config().openMs);
    e.trips++;
    this.transition(id, e, 'open', reason);
  }

  reset(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.failures = 0;
    e.probesInFlight = 0;
    e.currentOpenMs = 0;
    this.transition(id, e, 'closed', 'manual reset');
  }

  snapshot(id: string, now = Date.now()): CircuitSnapshot {
    const state = this.state(id, now);
    const e = this.entries.get(id);
    return {
      id,
      state,
      failures: e?.failures ?? 0,
      openUntil: e && state === 'open' ? e.openUntil : null,
      lastFailure: e?.lastFailure,
      trips: e?.trips ?? 0
    };
  }

  all(now = Date.now()): CircuitSnapshot[] {
    return [...this.entries.keys()].map((id) => this.snapshot(id, now));
  }

  forget(id: string) {
    this.entries.delete(id);
  }
}
