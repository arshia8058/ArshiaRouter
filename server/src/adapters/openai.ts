import type { AdapterContext, GatewayRequest, ProviderAdapter, RemoteModel, StreamTranslator, UpstreamHttpRequest, Usage } from './types.js';
import { ENDPOINT_PATHS } from './types.js';
import { SseParser } from './sse.js';
import { replaceMultipartField } from './multipart.js';
import type { Provider } from '../types.js';
import { applyAuth, buildUrl, customHeaders, withExtraBody } from './common.js';
import type { PathKey } from './common.js';

function auth(provider: Provider, apiKey: string): { headers: Record<string, string>; query: Record<string, string> } {
  const a = applyAuth(provider, apiKey, 'bearer');
  return { headers: { ...customHeaders(provider), ...a.headers }, query: a.query };
}

const PATH_KEY: Partial<Record<string, PathKey>> = { chat: 'chat', embeddings: 'embeddings' };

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
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    const out: RemoteModel[] = [];
    for (const m of list) {
      const id = typeof m === 'string' ? m : m?.id ?? m?.name ?? m?.model;
      if (typeof id !== 'string' || !id) continue;
      const lower = id.toLowerCase();
      const category = /embed/.test(lower) ? 'embedding' : /(dall-e|image|flux|stable-diffusion|sdxl)/.test(lower) ? 'image' : /(whisper|tts|audio|speech|transcribe)/.test(lower) ? 'audio' : 'chat';
      out.push({
        id,
        contextLength: typeof m?.context_length === 'number' ? m.context_length : typeof m?.context_window === 'number' ? m.context_window : null,
        category,
        caps: category === 'chat' ? { streaming: true } : category === 'embedding' ? { embeddings: true, streaming: false } : { streaming: false }
      });
    }
    return out;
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
    const body: Record<string, any> = withExtraBody({ ...(req.json ?? {}), model: ctx.upstreamModel }, ctx.provider);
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
