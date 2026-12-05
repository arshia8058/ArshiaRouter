/** Passive health statistics per candidate key: EWMA latency and a rolling success ratio. */
export interface KeyStats {
  latencyEwma: number | null;
  ttfbEwma: number | null;
  successEwma: number; // 0..1
  samples: number;
  lastOkAt: number | null;
  lastFailAt: number | null;
  inFlight: number;
}

const ALPHA = 0.2;

export class HealthTracker {
  private stats = new Map<number, KeyStats>();

  get(id: number): KeyStats {
    let s = this.stats.get(id);
    if (!s) {
      s = { latencyEwma: null, ttfbEwma: null, successEwma: 1, samples: 0, lastOkAt: null, lastFailAt: null, inFlight: 0 };
      this.stats.set(id, s);
    }
    return s;
  }

  start(id: number) {
    this.get(id).inFlight++;
  }

  end(id: number) {
    const s = this.get(id);
    s.inFlight = Math.max(0, s.inFlight - 1);
  }

  ok(id: number, latencyMs: number, ttfbMs?: number | null) {
    const s = this.get(id);
    s.latencyEwma = s.latencyEwma == null ? latencyMs : s.latencyEwma * (1 - ALPHA) + latencyMs * ALPHA;
    if (ttfbMs != null) s.ttfbEwma = s.ttfbEwma == null ? ttfbMs : s.ttfbEwma * (1 - ALPHA) + ttfbMs * ALPHA;
    s.successEwma = s.successEwma * (1 - ALPHA) + ALPHA;
    s.samples++;
    s.lastOkAt = Date.now();
  }

  fail(id: number) {
    const s = this.get(id);
    s.successEwma = s.successEwma * (1 - ALPHA);
    s.samples++;
    s.lastFailAt = Date.now();
  }

  /** Higher is better. */
  score(id: number): number {
    const s = this.get(id);
    const lat = s.ttfbEwma ?? s.latencyEwma ?? 0;
    return s.successEwma / (1 + lat / 1000) / (1 + s.inFlight * 0.05);
  }

  forget(id: number) {
    this.stats.delete(id);
  }
}
