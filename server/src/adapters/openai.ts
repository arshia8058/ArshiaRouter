import type { AdapterContext, GatewayRequest, ProviderAdapter, RemoteModel, StreamTranslator, UpstreamHttpRequest, Usage } from './types.js';
import { ENDPOINT_PATHS } from './types.js';
import { SseParser } from './sse.js';
import { replaceMultipartField } from './multipart.js';
import type { ModelCaps, Provider } from '../types.js';
import { applyAuth, applyParamPolicy, buildUrl, customHeaders, withExtraBody } from './common.js';
import type { PathKey } from './common.js';

function auth(provider: Provider, apiKey: string): { headers: Record<string, string>; query: Record<string, string> } {
  const a = applyAuth(provider, apiKey, 'bearer');
  return { headers: { ...customHeaders(provider), ...a.headers }, query: a.query };
}

const PATH_KEY: Partial<Record<string, PathKey>> = { chat: 'chat', embeddings: 'embeddings', responses: 'responses' };

export function usageFromOpenAI(u: any): Usage | null {
  if (!u || typeof u !== 'object') return null;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return null;
  return { promptTokens: prompt || 0, completionTokens: completion || 0 };
}

/** Zero-copy passthrough translator that only observes the stream for usage and output size. */
export class OpenAIPassthroughStream implements StreamTranslator {
  private parser = new SseParser();
  private _usage: Usage | null = null;
  private chars = 0;
  private _error: string | null = null;

  constructor(private readonly responsesApi = false) {}

  private observe(data: string) {
    if (data === '[DONE]') return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (this.responsesApi) {
      if (typeof j?.delta === 'string') this.chars += j.delta.length;
      const u = j?.response?.usage;
      if (u) this._usage = usageFromOpenAI(u);
      if (j?.type === 'error' || j?.type === 'response.failed') this._error = j?.error?.message ?? j?.response?.error?.message ?? 'upstream error';
      return;
    }
    if (j?.error) this._error = typeof j.error === 'string' ? j.error : j.error.message ?? 'upstream error';
    const choices = j?.choices;
    if (Array.isArray(choices)) {
      for (const c of choices) {
        const d = c?.delta ?? {};
        if (typeof d.content === 'string') this.chars += d.content.length;
        if (typeof d.reasoning_content === 'string') this.chars += d.reasoning_content.length;
        if (typeof c?.text === 'string') this.chars += c.text.length;
        if (Array.isArray(d.tool_calls)) for (const t of d.tool_calls) this.chars += (t?.function?.arguments ?? '').length;
      }
    }
    if (j?.usage) {
      const u = usageFromOpenAI(j.usage);
      if (u) this._usage = u;
    }
  }

  push(chunk: Buffer): Array<string | Buffer> {
    for (const ev of this.parser.push(chunk)) this.observe(ev.data);
    return [chunk];
  }

  end(): Array<string | Buffer> {
    for (const ev of this.parser.end()) this.observe(ev.data);
    return [];
  }

  usage() {
    return this._usage;
  }

  outputChars() {
    return this.chars;
  }

  error() {
    return this._error;
  }
}

const CTX_KEYS = ['context_length', 'context_window', 'contextLength', 'max_context_length', 'max_model_len', 'max_input_tokens', 'input_token_limit', 'inputTokenLimit', 'max_tokens_context'];
const firstInt = (o: any, keys: string[]): number | null => {
  if (!o || typeof o !== 'object') return null;
  for (const k of keys) {
    const v = typeof o[k] === 'string' && /^\d+$/.test(o[k]) ? Number(o[k]) : o[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.floor(v);
  }
  return null;
};

/** Pull the model array out of the many `/models` shapes seen in the wild. */
function modelArray(json: any): any[] {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return [];
  for (const k of ['data', 'models', 'result', 'results', 'items', 'list']) {
    const v = json[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object' && (Array.isArray(v.data) || Array.isArray(v.models))) return modelArray(v);
  }
  // `{ "gpt-4o": {...}, "o3": {...} }` maps (object values with model-ish fields)
  const vals = Object.entries(json).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v));
  if (vals.length && vals.every(([, v]: any) => 'context_length' in v || 'owned_by' in v || 'object' in v || 'max_tokens' in v)) {
    return vals.map(([id, v]: any) => ({ id, ...v }));
  }
  return [];
}

/**
 * Tolerant parser for OpenAI-style model lists, including OpenRouter / Kilo metadata
 * (`context_length`, `top_provider`, `supported_parameters`, `architecture`) and flag-style
 * catalogs (Pollinations `tools` / `vision` / `reasoning`). Unknown fields are ignored.
 */
export function parseModelList(json: any): RemoteModel[] {
  const out: RemoteModel[] = [];
  const seen = new Set<string>();
  for (const m of modelArray(json)) {
    const raw = typeof m === 'string' ? m : m?.id ?? m?.model ?? m?.name ?? m?.slug;
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const lower = id.toLowerCase();
    const outMods: string[] = Array.isArray(m?.architecture?.output_modalities) ? m.architecture.output_modalities : Array.isArray(m?.output_modalities) ? m.output_modalities : [];
    const inMods: string[] = Array.isArray(m?.architecture?.input_modalities) ? m.architecture.input_modalities : Array.isArray(m?.input_modalities) ? m.input_modalities : [];
    const type = String(m?.type ?? m?.task ?? '').toLowerCase();
    const category =
      /embed/.test(lower) || /embed/.test(type) ? 'embedding'
      : /(dall-e|gpt-image|imagen|flux|stable-diffusion|sdxl)/.test(lower) || (outMods.includes('image') && !outMods.includes('text')) || /image/.test(type) ? 'image'
      : /(whisper|tts|transcribe)/.test(lower) || /(audio|speech|tts|stt)/.test(type) ? 'audio'
      : 'chat';
    const params: string[] = Array.isArray(m?.supported_parameters) ? m.supported_parameters : [];
    const caps: ModelCaps = category === 'chat' ? { streaming: true } : category === 'embedding' ? { embeddings: true, streaming: false } : { streaming: false };
    if (category === 'chat') {
      const c = m?.capabilities && typeof m.capabilities === 'object' && !Array.isArray(m.capabilities) ? m.capabilities : {};
      const flag = (...v: any[]) => v.find((x) => typeof x === 'boolean');
      const tools = flag(m?.tools, c.tools, c.function_calling, c.tool_calls, params.length ? params.includes('tools') : undefined);
      const vision = flag(m?.vision, c.vision, inMods.length ? inMods.includes('image') : undefined);
      const reasoning = flag(m?.reasoning, c.reasoning, params.length ? params.includes('reasoning') || params.includes('include_reasoning') : undefined);
      if (tools !== undefined) caps.tools = tools;
      if (vision !== undefined) caps.vision = vision;
      if (reasoning !== undefined) caps.reasoning = reasoning;
      if (params.includes('response_format') || params.includes('structured_outputs')) caps.json = true;
    }
    out.push({
      id,
      contextLength: firstInt(m, CTX_KEYS) ?? firstInt(m?.top_provider, ['context_length']) ?? firstInt(m?.limits, ['context', 'context_length']),
      category,
      caps
    });
  }
  return out;
}

export const openaiCompatibleAdapter: ProviderAdapter = {
  id: 'openai-compatible',
  label: 'OpenAI Compatible',
  description: 'هر سرویس سازگار با OpenAI API (OpenAI، OpenRouter، Groq، DeepSeek، Together، Ollama، LM Studio، vLLM و ...)',
  requiresKey: false,
  supports: ['chat', 'completions', 'embeddings', 'responses', 'images', 'speech', 'transcriptions', 'translations'],

  buildListModels(provider, apiKey): UpstreamHttpRequest {
    const a = auth(provider, apiKey);
    return { url: buildUrl(provider, 'models', '/models', a.query), method: 'GET', headers: { ...a.headers, accept: 'application/json' } };
  },

  parseListModels(json): RemoteModel[] {
    return parseModelList(json);
  },

  buildRequest(ctx: AdapterContext, req: GatewayRequest): UpstreamHttpRequest {
    const a = auth(ctx.provider, ctx.apiKey);
    const url = buildUrl(ctx.provider, PATH_KEY[req.endpoint] ?? null, ENDPOINT_PATHS[req.endpoint], a.query, ctx.upstreamModel);
    const headers = a.headers;
    if (req.raw) {
      return {
        url,
        method: 'POST',
        headers: { ...headers, 'content-type': req.raw.contentType },
        body: replaceMultipartField(req.raw.buffer, req.raw.contentType, 'model', ctx.upstreamModel)
      };
    }
    const body: Record<string, any> = applyParamPolicy(withExtraBody({ ...(req.json ?? {}), model: ctx.upstreamModel }, ctx.provider), ctx.provider, ctx.dropParams);
    if (req.stream && (req.endpoint === 'chat' || req.endpoint === 'completions') && ctx.streamUsage && !body.stream_options) {
      body.stream_options = { include_usage: true };
    }
    return {
      url,
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: req.stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(body)
    };
  },

  transformResponse(_ctx, _req, json) {
    return json;
  },

  extractUsage(json) {
    return usageFromOpenAI(json?.usage);
  },

  createStreamTranslator(_ctx, req) {
    return new OpenAIPassthroughStream(req.endpoint === 'responses');
  }
};
