import fs from 'node:fs';
import path from 'node:path';
import { openRawDatabase, type DB, type OpenOptions } from './driver.js';

export type { DB } from './driver.js';

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    password_changed_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX idx_sessions_expires ON sessions(expires_at);
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    adapter TEXT NOT NULL,
    base_url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    weight INTEGER NOT NULL DEFAULT 1,
    rpm_limit INTEGER NOT NULL DEFAULT 0,
    timeout_ms INTEGER NOT NULL DEFAULT 0,
    headers_enc TEXT,
    options TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE provider_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    key_enc TEXT NOT NULL,
    key_hint TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    weight INTEGER NOT NULL DEFAULT 1,
    rpm_limit INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_error_at INTEGER,
    last_used_at INTEGER,
    cooldown_until INTEGER,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_provider_keys_provider ON provider_keys(provider_id);
  CREATE TABLE models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    upstream_id TEXT NOT NULL,
    display_name TEXT,
    category TEXT NOT NULL DEFAULT 'chat',
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    weight INTEGER NOT NULL DEFAULT 1,
    caps TEXT NOT NULL DEFAULT '{}',
    price_input REAL,
    price_output REAL,
    context_length INTEGER,
    fallback_model TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider_id, upstream_id)
  );
  CREATE INDEX idx_models_upstream ON models(upstream_id);
  CREATE TABLE aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    targets TEXT NOT NULL,
    strategy TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    description TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    rpm_limit INTEGER NOT NULL DEFAULT 0,
    daily_request_limit INTEGER NOT NULL DEFAULT 0,
    token_limit INTEGER NOT NULL DEFAULT 0,
    allowed_models TEXT NOT NULL DEFAULT '[]',
    requests_total INTEGER NOT NULL DEFAULT 0,
    tokens_total INTEGER NOT NULL DEFAULT 0,
    cost_total REAL NOT NULL DEFAULT 0,
    last_used_at INTEGER
  );
  CREATE TABLE request_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    api_key_id INTEGER,
    endpoint TEXT NOT NULL,
    requested_model TEXT,
    resolved_model TEXT,
    provider_id INTEGER,
    provider_key_id INTEGER,
    status_code INTEGER NOT NULL,
    success INTEGER NOT NULL,
    stream INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    tokens_estimated INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    ttfb_ms INTEGER,
    retries INTEGER NOT NULL DEFAULT 0,
    fallbacks INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    error TEXT,
    client_ip TEXT
  );
  CREATE INDEX idx_logs_ts ON request_logs(ts);
  CREATE INDEX idx_logs_provider_ts ON request_logs(provider_id, ts);
  CREATE INDEX idx_logs_key_ts ON request_logs(api_key_id, ts);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    level TEXT NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    meta TEXT
  );
  CREATE INDEX idx_events_ts ON events(ts);
  `,
  // 2: v1.1 — combo models, model testing history, per-model access status
  `
  CREATE TABLE combos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    models TEXT NOT NULL,
    retries INTEGER,
    timeout_ms INTEGER NOT NULL DEFAULT 0,
    failover TEXT NOT NULL DEFAULT 'default',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE combo_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    combo_id INTEGER NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    source TEXT NOT NULL,
    api_key_id INTEGER,
    stream INTEGER NOT NULL DEFAULT 0,
    success INTEGER NOT NULL,
    status_code INTEGER NOT NULL,
    final_model TEXT,
    provider_id INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    fallbacks INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    trail TEXT NOT NULL DEFAULT '[]',
    error TEXT
  );
  CREATE INDEX idx_combo_runs_combo_ts ON combo_runs(combo_id, ts);
  CREATE INDEX idx_combo_runs_ts ON combo_runs(ts);
  CREATE TABLE model_tests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    batch_id TEXT,
    model_id INTEGER,
    provider_id INTEGER,
    provider_name TEXT NOT NULL,
    upstream_model TEXT NOT NULL,
    provider_key_id INTEGER,
    mode TEXT NOT NULL,
    success INTEGER NOT NULL,
    valid INTEGER NOT NULL DEFAULT 0,
    http_status INTEGER,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    ttfb_ms INTEGER,
    response_model TEXT,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    output TEXT,
    error TEXT
  );
  CREATE INDEX idx_model_tests_ts ON model_tests(ts);
  CREATE INDEX idx_model_tests_model ON model_tests(model_id, ts);
  ALTER TABLE models ADD COLUMN test_status TEXT;
  ALTER TABLE models ADD COLUMN test_at INTEGER;
  ALTER TABLE models ADD COLUMN test_latency_ms INTEGER;
  ALTER TABLE models ADD COLUMN test_error TEXT;
  ALTER TABLE request_logs ADD COLUMN combo_id INTEGER;
  `
];

export async function openDatabase(file: string, opts: OpenOptions = {}): Promise<DB> {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = await openRawDatabase(file, opts);
  try {
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export function schemaVersion(): number {
  return MIGRATIONS.length;
}
