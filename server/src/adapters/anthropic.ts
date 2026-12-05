import crypto from 'node:crypto';
import type { AdapterContext, GatewayRequest, ProviderAdapter, RemoteModel, StreamTranslator, UpstreamHttpRequest, Usage } from './types.js';
import { SseParser, sseData } from './sse.js';
import type { Provider } from '../types.js';
import { applyAuth, buildUrl, customHeaders, withExtraBody } from './common.js';

/**
 * Anthropic Messages API adapter: translates OpenAI chat.completions <-> Anthropic messages,
 * including tool calls, images and streaming events. Written from the public API docs.
 */

const DEFAULT_VERSION = '2023-06-01';

function headers(provider: Provider, apiKey: string): Record<string, string> {
  return {
    'anthropic-version': provider.options?.anthropicVersion || DEFAULT_VERSION,
    ...customHeaders(provider),
    ...applyAuth(provider, apiKey, 'x-api-key').headers
  };
}

function authQuery(provider: Provider, apiKey: string): Record<string, string> {
  return applyAuth(provider, apiKey, 'x-api-key').query;
}

function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p?.type === 'text' ? p.text ?? '' : '')).join('');
  return '';
}

function convertPart(p: any): any | null {
  if (!p) return null;
  if (p.type === 'text') return { type: 'text', text: p.text ?? '' };
  if (p.type === 'image_url') {
    const url: string = typeof p.image_url === 'string' ? p.image_url : p.image_url?.url ?? '';
    const m = /^data:([^;]+);base64,(.*)$/s.exec(url);
    if (m) return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
    return { type: 'image', source: { type: 'url', url } };
  }
  return null;
}

function convertContent(content: any): any {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(convertPart).filter(Boolean);
  return '';
}

export function toAnthropicRequest(body: Record<string, any>, model: string): Record<string, any> {
  const system: string[] = [];
  const messages: any[] = [];
  const push = (role: 'user' | 'assistant', blocks: any) => {
    const arr = typeof blocks === 'string' ? [{ type: 'text', text: blocks }] : blocks;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...arr);
    else messages.push({ role, content: [...arr] });
  };
  for (const m of body.messages ?? []) {
    if (m.role === 'system' || m.role === 'developer') {
      system.push(textOf(m.content));
    } else if (m.role === 'user') {
      push('user', convertContent(m.content));
    } else if (m.role === 'assistant') {
      const blocks: any[] = [];
      const t = textOf(m.content);
      if (t) blocks.push({ type: 'text', text: t });
      for (const tc of m.tool_calls ?? []) {
        let input: any = {};
        try {
          input = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          input = { _raw: tc.function?.arguments };
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
      }
      if (blocks.length) push('assistant', blocks);
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) }]);
    }
  }
  const out: Record<string, any> = {
    model,
    messages,
    max_tokens: body.max_completion_tokens ?? body.max_tokens ?? 4096
  };
  if (system.length) out.system = system.join('\n\n');
  if (body.temperature != null) out.temperature = Math.min(1, Math.max(0, body.temperature));
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop != null) out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.stream) out.stream = true;
  if (body.user) out.metadata = { user_id: String(body.user) };
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools
      .filter((t: any) => t?.type === 'function' && t.function)
      .map((t: any) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters ?? { type: 'object', properties: {} } }));
    const tc = body.tool_choice;
    if (tc === 'required') out.tool_choice = { type: 'any' };
    else if (tc === 'none') out.tool_choice = { type: 'none' };
    else if (tc && typeof tc === 'object' && tc.function?.name) out.tool_choice = { type: 'tool', name: tc.function.name };
  }
  return out;
}

const STOP_MAP: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls', pause_turn: 'stop', refusal: 'content_filter' };

export function fromAnthropicResponse(json: any, requestedModel: string): any {
  let text = '';
  const toolCalls: any[] = [];
  for (const b of json?.content ?? []) {
    if (b.type === 'text') text += b.text;
    else if (b.type === 'tool_use') toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
  }
  const message: any = { role: 'assistant', content: text || (toolCalls.length ? null : '') };
  if (toolCalls.length) message.tool_calls = toolCalls;
  const pt = json?.usage?.input_tokens ?? 0;
  const ct = json?.usage?.output_tokens ?? 0;
  return {
    id: `chatcmpl-${json?.id ?? crypto.randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: requestedModel,
    choices: [{ index: 0, message, finish_reason: STOP_MAP[json?.stop_reason] ?? 'stop' }],
    usage: { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct }
  };
}

class AnthropicStream implements StreamTranslator {
  private parser = new SseParser();
  private id = `chatcmpl-${crypto.randomUUID()}`;
  private created = Math.floor(Date.now() / 1000);
  private prompt = 0;
  private completion = 0;
  private gotUsage = false;
  private chars = 0;
  private toolIndex = new Map<number, number>();
  private nextTool = 0;
  private finish: string | null = null;
  private done = false;
  private _error: string | null = null;
  private sentRole = false;

  constructor(private readonly model: string, private readonly includeUsage: boolean) {}

  private chunk(delta: any, finish: string | null = null): string {
    return sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finish }] });
  }

  private handle(ev: { event?: string; data: string }): string[] {
    let j: any;
    try {
      j = JSON.parse(ev.data);
    } catch {
      return [];
    }
    const type = j?.type ?? ev.event;
    const out: string[] = [];
    switch (type) {
      case 'message_start': {
        if (j.message?.id) this.id = `chatcmpl-${j.message.id}`;
        this.prompt = j.message?.usage?.input_tokens ?? 0;
        this.gotUsage = true;
        if (!this.sentRole) {
          out.push(this.chunk({ role: 'assistant', content: '' }));
          this.sentRole = true;
        }
        break;
      }
      case 'content_block_start': {
        const b = j.content_block;
        if (b?.type === 'tool_use') {
          const idx = this.nextTool++;
          this.toolIndex.set(j.index, idx);
          out.push(this.chunk({ tool_calls: [{ index: idx, id: b.id, type: 'function', function: { name: b.name, arguments: '' } }] }));
        }
        break;
      }
      case 'content_block_delta': {
        const d = j.delta;
        if (d?.type === 'text_delta') {
          this.chars += d.text.length;
          out.push(this.chunk({ content: d.text }));
        } else if (d?.type === 'input_json_delta') {
          const idx = this.toolIndex.get(j.index) ?? 0;
          this.chars += (d.partial_json ?? '').length;
          out.push(this.chunk({ tool_calls: [{ index: idx, function: { arguments: d.partial_json ?? '' } }] }));
        } else if (d?.type === 'thinking_delta') {
          this.chars += (d.thinking ?? '').length;
          out.push(this.chunk({ reasoning_content: d.thinking ?? '' }));
        }
        break;
      }
      case 'message_delta': {
        if (j.delta?.stop_reason) this.finish = STOP_MAP[j.delta.stop_reason] ?? 'stop';
        if (j.usage?.output_tokens != null) this.completion = j.usage.output_tokens;
        break;
      }
      case 'message_stop': {
        out.push(...this.finishOut());
        break;
      }
      case 'error': {
        this._error = j.error?.message ?? 'upstream error';
        out.push(sseData({ error: { message: this._error, type: j.error?.type ?? 'api_error', code: null } }));
        break;
      }
    }
    return out;
  }

  private finishOut(): string[] {
    if (this.done) return [];
    this.done = true;
    const out = [this.chunk({}, this.finish ?? 'stop')];
    if (this.includeUsage) {
      out.push(sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: { prompt_tokens: this.prompt, completion_tokens: this.completion, total_tokens: this.prompt + this.completion } }));
    }
    out.push('data: [DONE]\n\n');
    return out;
  }

  push(chunk: Buffer) {
    const out: string[] = [];
    for (const ev of this.parser.push(chunk)) out.push(...this.handle(ev));
    return out;
  }

  end() {
    const out: string[] = [];
    for (const ev of this.parser.end()) out.push(...this.handle(ev));
    if (!this.done && !this._error) out.push(...this.finishOut());
    return out;
  }

  usage(): Usage | null {
    return this.gotUsage ? { promptTokens: this.prompt, completionTokens: this.completion } : null;
  }

  outputChars() {
    return this.chars;
  }

  error() {
    return this._error;
  }
}

export const anthropicAdapter: ProviderAdapter = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  description: 'Anthropic Messages API با تبدیل خودکار به فرمت OpenAI (پیام‌ها، ابزارها، تصویر و Streaming)',
  defaultBaseUrl: 'https://api.anthropic.com/v1',
  requiresKey: true,
  supports: ['chat'],

  buildListModels(provider, apiKey): UpstreamHttpRequest {
    return { url: buildUrl(provider, 'models', '/models?limit=1000', authQuery(provider, apiKey)), method: 'GET', headers: { ...headers(provider, apiKey), accept: 'application/json' } };
  },

  parseListModels(json): RemoteModel[] {
    const list = Array.isArray(json?.data) ? json.data : [];
    return list
      .filter((m: any) => typeof m?.id === 'string')
      .map((m: any) => ({ id: m.id, category: 'chat', caps: { streaming: true, tools: true, vision: true } }));
  },

  buildRequest(ctx: AdapterContext, req: GatewayRequest): UpstreamHttpRequest {
    if (req.endpoint !== 'chat') throw new Error(`Anthropic adapter does not support ${req.endpoint}`);
    const body = withExtraBody(toAnthropicRequest(req.json ?? {}, ctx.upstreamModel), ctx.provider);
    return {
      url: buildUrl(ctx.provider, 'chat', '/messages', authQuery(ctx.provider, ctx.apiKey), ctx.upstreamModel),
      method: 'POST',
      headers: { ...headers(ctx.provider, ctx.apiKey), 'content-type': 'application/json', accept: req.stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(body)
    };
  },

  transformResponse(_ctx, req, json) {
    return fromAnthropicResponse(json, req.model);
  },

  extractUsage(json) {
    const u = json?.usage;
    if (!u) return null;
    return { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0 };
  },

  createStreamTranslator(_ctx, req) {
    const includeUsage = !!req.json?.stream_options?.include_usage;
    return new AnthropicStream(req.model, includeUsage);
  }
};
