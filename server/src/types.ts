export interface ModelCaps {
  streaming?: boolean;
  tools?: boolean;
  vision?: boolean;
  json?: boolean;
  reasoning?: boolean;
  embeddings?: boolean;
  images?: boolean;
  audio?: boolean;
}

export interface ProviderOptions {
  /** Inject stream_options.include_usage for streaming chat requests. */
  streamUsage?: boolean;
  /** Anthropic API version header. */
  anthropicVersion?: string;
  /** Free-form note. */
  note?: string;
}

export interface ProviderRow {
  id: number;
  name: string;
  adapter: string;
  base_url: string;
  enabled: number;
  priority: number;
  weight: number;
  rpm_limit: number;
  timeout_ms: number;
  headers_enc: string | null;
  options: string;
  created_at: number;
  updated_at: number;
}

export interface Provider {
  id: number;
  name: string;
  adapter: string;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  weight: number;
  rpmLimit: number;
  timeoutMs: number;
  headers: Record<string, string>;
  options: ProviderOptions;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderKeyRow {
  id: number;
  provider_id: number;
  label: string;
  key_enc: string;
  key_hint: string;
  enabled: number;
  priority: number;
  weight: number;
  rpm_limit: number;
  last_error: string | null;
  last_error_at: number | null;
  last_used_at: number | null;
  cooldown_until: number | null;
  success_count: number;
  failure_count: number;
  created_at: number;
}

export interface ProviderKey {
  id: number;
  providerId: number;
  label: string;
  keyEnc: string;
  keyHint: string;
  enabled: boolean;
  priority: number;
  weight: number;
  rpmLimit: number;
  lastError: string | null;
  lastErrorAt: number | null;
  lastUsedAt: number | null;
  cooldownUntil: number | null;
  successCount: number;
  failureCount: number;
  createdAt: number;
}

export interface ModelRow {
  id: number;
  provider_id: number;
  upstream_id: string;
  display_name: string | null;
  category: string;
  enabled: number;
  priority: number;
  weight: number;
  caps: string;
  price_input: number | null;
  price_output: number | null;
  context_length: number | null;
  fallback_model: string | null;
  source: string;
  created_at: number;
  updated_at: number;
}

export interface Model {
  id: number;
  providerId: number;
  upstreamId: string;
  displayName: string | null;
  category: string;
  enabled: boolean;
  priority: number;
  weight: number;
  caps: ModelCaps;
  priceInput: number | null;
  priceOutput: number | null;
  contextLength: number | null;
  fallbackModel: string | null;
  source: 'auto' | 'manual';
  createdAt: number;
  updatedAt: number;
}

export interface Alias {
  id: number;
  name: string;
  targets: string[];
  strategy: string | null;
  enabled: boolean;
  description: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  status: 'active' | 'revoked';
  createdAt: number;
  expiresAt: number | null;
  rpmLimit: number;
  dailyRequestLimit: number;
  tokenLimit: number;
  allowedModels: string[];
  requestsTotal: number;
  tokensTotal: number;
  costTotal: number;
  lastUsedAt: number | null;
}

export interface RequestLogEntry {
  ts: number;
  apiKeyId: number | null;
  endpoint: string;
  requestedModel: string | null;
  resolvedModel: string | null;
  providerId: number | null;
  providerKeyId: number | null;
  statusCode: number;
  success: boolean;
  stream: boolean;
  promptTokens: number;
  completionTokens: number;
  tokensEstimated: boolean;
  latencyMs: number;
  ttfbMs: number | null;
  retries: number;
  fallbacks: number;
  cost: number;
  error: string | null;
  clientIp: string | null;
}
