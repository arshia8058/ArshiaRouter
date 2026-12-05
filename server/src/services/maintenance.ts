import type { DB } from '../db/database.js';
import type { SettingsService } from './settings.js';
import type { LogService } from './logging.js';
import type { AuthService } from './auth.js';

/**
 * Retention job: prunes request logs, combo runs, model tests (log retention) and events (event retention)
 * hourly, at startup and whenever retention settings change.
 */
export class Maintenance {
  private timer: NodeJS.Timeout | null = null;
  private lastRetention = '';
  lastRun: { ts: number; requests: number; events: number; comboRuns: number; modelTests: number } | null = null;

  constructor(
    private readonly db: DB,
    private readonly settings: SettingsService,
    private readonly logs: LogService,
    private readonly auth: AuthService
  ) {
    settings.onChange((s) => {
      const key = `${s.general.logRetentionDays}:${s.general.eventRetentionDays}`;
      if (this.timer && key !== this.lastRetention) this.prune();
    });
  }

  prune() {
    try {
      this.logs.flush();
      const g = this.settings.general;
      this.lastRetention = `${g.logRetentionDays}:${g.eventRetentionDays}`;
      const r = this.logs.prune(g.logRetentionDays, g.eventRetentionDays);
      this.auth.pruneSessions();
      this.lastRun = { ts: Date.now(), ...r };
      const n = r.requests + r.events + r.comboRuns + r.modelTests;
      if (n) this.logs.event('info', 'maintenance', `Pruned ${r.requests} request logs, ${r.comboRuns} combo runs, ${r.modelTests} model tests and ${r.events} events`);
      return r;
    } catch (e) {
      this.logs.event('error', 'maintenance', `Prune failed: ${(e as Error).message}`);
      return null;
    }
  }

  start(intervalMs = 3600_000) {
    if (this.timer) return;
    this.prune();
    this.timer = setInterval(() => this.prune(), intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
