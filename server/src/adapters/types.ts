import type { ModelCaps, Provider } from '../types.js';

export type Endpoint = 'chat' | 'completions' | 'embeddings' | 'responses' | 'images' | 'speech' | 'transcriptions' | 'translations';

export const ENDPOINT_PATHS: Record<Endpoint, string> = {
  chat: '/chat/completions',
  completions: '/completions',
  embeddings: '/embeddings',
  responses: '/responses',
  images: '/images/generations',
  speech: '/audio/speech',
  transcriptions: '/audio/transcriptions',
  translations: '/audio/translations'
};

/** The client request after gateway parsing. */
export interface GatewayRequest {
  endpoint: Endpoint;
  /** Model name requested by the client. */
  model: string;
  stream: boolean;
  /** JSON body (all endpoints except multipart audio). */
  json?: Record<string, any>;
  /** Raw multipart body for audio uploads. */
  raw?: { buffer: Buffer; contentType: string };
}

export interface UpstreamHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string | Buffer;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface RemoteModel {
  id: string;
  contextLength?: number | null;
  caps?: ModelCaps;
  category?: string;
}

/** Converts upstream stream bytes to OpenAI-format SSE text. */
export interface StreamTranslator {
  /** Returns output to write (string or the original buffer for zero-copy passthrough). */
  push(chunk: Buffer): Array<string | Buffer>;
  /** Flush at end of upstream stream. */
  end(): Array<string | Buffer>;
  usage(): Usage | null;
  /** Number of output characters observed (for token estimation). */
  outputChars(): number;
  /** Upstream reported an in-band error event. */
  error(): string | null;
}

export interface AdapterContext {
  provider: Provider;
  apiKey: string;
  /** Upstream model id. */
  upstreamModel: string;
  streamUsage: boolean;
  /** Request fields to remove for this attempt (configured + learned from earlier upstream 400s). */
  dropParams?: Set<string>;
}

export interface ProviderAdapter {
  id: string;
  label: string;
  description: string;
  defaultBaseUrl?: string;
  /** Whether the provider requires an API key. */
  requiresKey: boolean;
  supports: Endpoint[];
  /** Build request for model listing / connection testing. */
  buildListModels(provider: Provider, apiKey: string): UpstreamHttpRequest;
  parseListModels(json: any, provider?: Provider): RemoteModel[];
  /** False when this provider has no model-list endpoint (the connection test then sends a real chat request). Default: true. */
  canListModels?(provider: Provider): boolean;
  /** Whether a 2xx upstream response should be consumed as a stream. Default: stream requested and content-type is SSE. */
  isStreamResponse?(ctx: AdapterContext, req: GatewayRequest, contentType: string): boolean;
  /** Build the upstream request for a gateway call. */
  buildRequest(ctx: AdapterContext, req: GatewayRequest): UpstreamHttpRequest;
  /** Convert a non-streaming upstream JSON response into OpenAI format. */
  transformResponse(ctx: AdapterContext, req: GatewayRequest, json: any): any;
  /** Extract usage from a non-streaming (OpenAI-format) response. */
  extractUsage(json: any): Usage | null;
  /** Create a streaming translator for SSE responses. */
  createStreamTranslator(ctx: AdapterContext, req: GatewayRequest): StreamTranslator;
}

export interface ProviderPreset {
  id: string;
  label: string;
  adapter: string;
  baseUrl: string;
  local?: boolean;
  docs?: string;
}

export function isStreamResponse(adapter: ProviderAdapter, ctx: AdapterContext, req: GatewayRequest, contentType: string): boolean {
  return adapter.isStreamResponse ? adapter.isStreamResponse(ctx, req, contentType) : req.stream && contentType.includes('text/event-stream');
}
