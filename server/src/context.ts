import path from 'node:path';
import type { AppConfig } from './config.js';
import { openDatabase } from './db/database.js';
import type { DB } from './db/database.js';
import { Store } from './db/store.js';
import { SecretBox, loadMasterKey } from './security/crypto.js';
import { SettingsService } from './services/settings.js';
import { LogService } from './services/logging.js';
import { HttpClient } from './services/http.js';
import { RouterEngine } from './router/engine.js';
import { ApiKeyService } from './services/apikeys.js';
import { SlidingWindowLimiter, LoginGuard } from './security/ratelimit.js';
import { AuthService } from './services/auth.js';
import { HealthChecker } from './services/healthcheck.js';
import { ensureWritableDataDir } from './datadir.js';
import { PublicUrlService } from './services/publicurl.js';
import { ComboRunService } from './services/combos.js';
import { ModelTestService } from './services/modeltest.js';
import { Maintenance } from './services/maintenance.js';
import { UpdateService } from './update/service.js';
import { ModelSyncService } from './services/modelsync.js';

export interface AppContext {
  config: AppConfig;
  db: DB;
  box: SecretBox;
  store: Store;
  settings: SettingsService;
  logs: LogService;
  http: HttpClient;
  engine: RouterEngine;
  apiKeys: ApiKeyService;
  auth: AuthService;
  healthChecker: HealthChecker;
  modelSync: ModelSyncService;
  ipLimiter: SlidingWindowLimiter;
  loginGuard: LoginGuard;
  publicUrl: PublicUrlService;
  comboRuns: ComboRunService;
  modelTests: ModelTestService;
  maintenance: Maintenance;
  updates: UpdateService;
  /** Actual TCP port after listen() (set by index.ts). */
  listenPort?: number;
  startedAt: number;
  keySource: 'env' | 'file' | 'generated';
  dbFile: string;
  close(): Promise<void>;
}

export async function createContext(config: AppConfig): Promise<AppContext> {
  ensureWritableDataDir(config.dataDir);
  const dbFile = path.join(config.dataDir, 'arshiarouter.db');
  const db = await openDatabase(dbFile, { driver: config.dbDriver });
  const mk = loadMasterKey(config.dataDir, config.secretKey);
  const box = new SecretBox(mk.key);
  const store = new Store(db, box);
  const settings = new SettingsService(db);
  const logs = new LogService(db, config.quiet);
  const http = new HttpClient(() => settings.general.allowPrivateProviderUrls, settings.router.connectTimeoutMs);
  settings.onChange((s) => http.setConnectTimeout(s.router.connectTimeoutMs));
  const engine = new RouterEngine(store, settings, http, logs);
  const apiKeys = new ApiKeyService(store);
  const auth = new AuthService(db, settings, config);
  const healthChecker = new HealthChecker(store, settings, http, engine, logs);
  const modelSync = new ModelSyncService(store, settings, healthChecker, logs);
  const comboRuns = new ComboRunService(db);
  const modelTests = new ModelTestService(db, store, http, settings, logs);
  const maintenance = new Maintenance(db, settings, logs, auth);
  const updates = new UpdateService({
    version: config.version,
    appDir: config.appDir,
    dataDir: config.dataDir,
    dbFile,
    enabled: config.selfUpdate,
    db,
    box,
    logs,
    settings
  });
  const ctx: AppContext = {
    config,
    db,
    box,
    store,
    settings,
    logs,
    http,
    engine,
    apiKeys,
    auth,
    healthChecker,
    modelSync,
    ipLimiter: new SlidingWindowLimiter(60_000),
    loginGuard: new LoginGuard(5, 60_000, 60 * 60_000),
    publicUrl: new PublicUrlService(config.basePath, {
      load: () => settings.getState('publicOrigin'),
      save: (o) => settings.setState('publicOrigin', o)
    }),
    comboRuns,
    modelTests,
    maintenance,
    updates,
    startedAt: Date.now(),
    keySource: mk.source,
    dbFile,
    async close() {
      maintenance.stop();
      updates.stop();
      healthChecker.stop();
      modelSync.stop();
      logs.stop();
      await http.close().catch(() => undefined);
      db.close(); // node:sqlite: checkpoints WAL; sql.js: final atomic save
    }
  };
  if (mk.source === 'generated') logs.event('info', 'security', `Generated new master encryption key at ${path.join(config.dataDir, 'secret.key')} — back this file up.`);
  await auth.bootstrap(logs);
  logs.start();
  return ctx;
}
