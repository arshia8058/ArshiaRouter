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
  /** How the API key is sent. Unset = the adapter's native style (Bearer / x-api-key). */
  authStyle?: 'bearer' | 'header' | 'query' | 'none';
  /** Header name for authStyle=header (e.g. "api-key"). */
  authHeaderName?: string;
  /** Optional prefix for authStyle=header (e.g. "Token "). */
  authPrefix?: string;
  /** Query parameter name for authStyle=query (e.g. "key"). */
  authQueryParam?: string;
  /** Path overrides relative to the base URL; `{{model}}` is substituted. */
  paths?: { chat?: string; models?: string; embeddings?: string; responses?: string };
  /** Request fields never sent to this provider (e.g. ["reasoning_effort", "parallel_tool_calls"]). */
  dropParams?: string[];
  /** Fields forced on every request (client values lose); null removes the field. */
  paramOverrides?: Record<string, any>;
  /** Forward OpenRouter-only fields (provider, transforms, route, plugins, models[], usage{}) to a non-OpenRouter host. */
  forwardOpenRouterFields?: boolean;
  /** Retry policy for this provider (pre-stream failures only): extra attempts on the same provider and base backoff. */
  retry?: { attempts?: number; backoffMs?: number };
  /** Extra default JSON body params merged into every request (client values win). */
  extraBody?: Record<string, any>;
  /** Default upstream model id: used for `<provider>` requests, connection tests and test messages. */
  defaultModel?: string;
  /** Custom HTTP protocol mapping (adapter "custom-http"). */
  custom?: CustomHttpConfig;
}

export interface CustomHttpConfig {
  /** JSON request body template with {{placeholders}}. */
  requestTemplate: string;
  response: {
    content: string;
    finishReason?: string;
    promptTokens?: string;
    completionTokens?: string;
    model?: string;
    /** Path of an in-body error (default "error"). */
    error?: string;
  };
  models?: { listPath?: string; idField?: string };
  stream?: {
    mode: 'none' | 'sse' | 'ndjson';
    deltaPath?: string;
    finishReasonPath?: string;
    promptTokensPath?: string;
    completionTokensPath?: string;
    /** Data value that ends the stream (default "[DONE]"). */
    doneValue?: string;
  };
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
  test_status?: string | null;
  test_at?: number | null;
  test_latency_ms?: number | null;
  test_error?: string | null;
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
  /** Result of the last real access test: ok | invalid | error | null (never tested). */
  testStatus?: string | null;
  testAt?: number | null;
  testLatencyMs?: number | null;
  testError?: string | null;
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
  comboId?: number | null;
}

export const COMBO_FAILOVER = ['default', 'any', 'none'] as const;
/**
 * default: fail over on provider-side errors (timeouts, 5xx, 429, quota, auth, 404) — 4xx client errors stop.
 * any:     also fail over on 4xx client errors (models may differ in what they accept).
 * none:    never leave the primary model (only retries and its provider keys).
 */
export type ComboFailover = (typeof COMBO_FAILOVER)[number];

export interface Combo {
  id: number;
  name: string;
  description: string | null;
  enabled: boolean;
  /** Ordered targets: first = primary, rest = fallbacks. Each is `provider/model`, a model id or an alias. */
  models: string[];
  /** Retries per candidate (null = router default). */
  retries: number | null;
  /** Per-attempt timeout until response headers, ms (0 = provider/router default). */
  timeoutMs: number;
  failover: ComboFailover;
  createdAt: number;
  updatedAt: number;
}

export interface AttemptTrace {
  provider: string;
  model: string;
  key: string | null;
  status: number;
  kind: string;
  ms: number;
  error?: string;
}
