import crypto from 'node:crypto';
import type { AdapterContext, GatewayRequest, ProviderAdapter, RemoteModel, StreamTranslator, UpstreamHttpRequest, Usage } from './types.js';
import { SseParser, sseData } from './sse.js';
import type { Provider } from '../types.js';
import { applyAuth, customHeaders, withExtraBody } from './common.js';

/**
 * Google Gemini native API adapter (generativelanguage.googleapis.com/v1beta), written from
 * Google's public REST reference: models.list, models.generateContent,
 * models.streamGenerateContent (alt=sse) and models.batchEmbedContents.
 *
 * OpenAI chat.completions <-> Gemini GenerateContent, including system instructions,
 * images (data: URLs → inlineData), tools (functionDeclarations), tool_choice
 * (functionCallingConfig), tool results (functionResponse), streaming and usage.
 *
 * Gemini 2.5+/3 "thought signatures": a functionCall part may carry `thoughtSignature`, which
 * must be sent back with that part on the next turn. OpenAI clients only round-trip the tool
 * call id, so the signature is kept in a bounded in-memory map keyed by the id we hand out
 * (and also exposed as `extra_content.google.thought_signature`, the same field Google's own
 * OpenAI-compatible endpoint uses).
 */

export const GEMINI_DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';

// ---------- thought signature store (bounded LRU, 1 h TTL) ----------
const SIG_MAX = 5000;
const SIG_TTL = 3600_000;
const signatures = new Map<string, { sig: string; at: number }>();
function rememberSignature(id: string, sig: string) {
  signatures.delete(id);
  signatures.set(id, { sig, at: Date.now() });
  while (signatures.size > SIG_MAX) signatures.delete(signatures.keys().next().value as string);
}
function recallSignature(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const e = signatures.get(id);
  if (!e) return undefined;
  if (Date.now() - e.at > SIG_TTL) {
    signatures.delete(id);
    return undefined;
  }
  return e.sig;
}
export function _signatureCount() {
  return signatures.size;
}

function newCallId() {
  return `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

function headers(provider: Provider, apiKey: string): { headers: Record<string, string>; query: Record<string, string> } {
  // Gemini's native auth is the x-goog-api-key header (?key= also works: authStyle "query").
  const p: Provider = provider.options?.authStyle ? provider : { ...provider, options: { ...provider.options, authStyle: 'header', authHeaderName: 'x-goog-api-key', authPrefix: '' } };
  const a = applyAuth(p, apiKey, 'header');
  return { headers: { ...customHeaders(provider), ...a.headers }, query: a.query };
}

/** `gemini-2.5-flash` → `models/gemini-2.5-flash`; `tunedModels/x` and `models/x` are kept. */
export function geminiResource(model: string): string {
  const m = model.trim();
  return m.includes('/') ? m : `models/${m}`;
}

function url(provider: Provider, path: string, query: Record<string, string>): string {
  const base = (provider.baseUrl || GEMINI_DEFAULT_BASE).replace(/\/+$/, '');
  const u = new URL(base + path);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return u.toString();
}

/** Path with a custom override (relative, `{{model}}` → resource name without encoding the slash). */
function pathFor(provider: Provider, key: 'chat' | 'models' | 'embeddings', def: string, model?: string): string {
  const custom = provider.options?.paths?.[key];
  let p = typeof custom === 'string' && custom.trim() ? custom.trim() : def;
  if (model !== undefined) p = p.replace(/\{\{\s*model\s*\}\}/g, model.split('/').map(encodeURIComponent).join('/'));
  return p.startsWith('/') ? p : `/${p}`;
}

// ---------- JSON Schema → Gemini Schema ----------
const SCHEMA_KEYS = new Set(['type', 'format', 'title', 'description', 'nullable', 'enum', 'maxItems', 'minItems', 'properties', 'required', 'minProperties', 'maxProperties', 'minLength', 'maxLength', 'pattern', 'example', 'anyOf', 'propertyOrdering', 'default', 'items', 'minimum', 'maximum']);

/** Keep only the OpenAPI-subset fields Gemini's `Schema` accepts; resolve local $refs; ["x","null"] → nullable. */
export function toGeminiSchema(schema: any, root: any = schema, depth = 0): any {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || depth > 32) return schema && typeof schema === 'object' ? {} : schema;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/')) {
    const target = schema.$ref
      .slice(2)
      .split('/')
      .reduce((o: any, k: string) => (o && typeof o === 'object' ? o[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), root);
    return toGeminiSchema({ ...(target ?? {}), ...(schema.description ? { description: schema.description } : {}) }, root, depth + 1);
  }
  const out: any = {};
  let s = schema;
  if (Array.isArray(s.oneOf) && !s.anyOf) s = { ...s, anyOf: s.oneOf };
  if (Array.isArray(s.allOf) && s.allOf.length === 1) s = { ...s.allOf[0], ...s, allOf: undefined };
  if (s.const !== undefined && s.enum === undefined) s = { ...s, enum: [s.const] };
  for (const [k, v] of Object.entries(s)) {
    if (!SCHEMA_KEYS.has(k) || v === undefined) continue;
    if (k === 'type') {
      if (Array.isArray(v)) {
        const nonNull = v.filter((t) => t !== 'null');
        if (nonNull.length !== v.length) out.nullable = true;
        if (nonNull.length === 1) out.type = nonNull[0];
        else if (nonNull.length > 1) out.anyOf = nonNull.map((t) => ({ type: t }));
      } else out.type = v;
    } else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, any>).map(([pk, pv]) => [pk, toGeminiSchema(pv, root, depth + 1)]));
    } else if (k === 'items') {
      out.items = Array.isArray(v) ? toGeminiSchema(v[0] ?? {}, root, depth + 1) : toGeminiSchema(v, root, depth + 1);
    } else if (k === 'anyOf' && Array.isArray(v)) {
      const variants = v.filter((x: any) => !(x && x.type === 'null'));
      if (variants.length !== v.length) out.nullable = true;
      if (variants.length === 1) Object.assign(out, toGeminiSchema(variants[0], root, depth + 1));
      else out.anyOf = variants.map((x: any) => toGeminiSchema(x, root, depth + 1));
    } else if (k === 'enum' && Array.isArray(v)) {
      out.enum = v.filter((x) => x !== null).map(String);
      if (!out.type) out.type = 'string';
    } else if (k === 'required' && Array.isArray(v)) {
      out.required = v;
    } else if (k === 'format') {
      // Gemini only accepts a few formats; unknown ones are rejected
      if (['enum', 'date-time', 'int32', 'int64', 'float', 'double'].includes(String(v))) out.format = v;
    } else out[k] = v;
  }
  if (out.required && out.properties) out.required = out.required.filter((r: string) => r in out.properties);
  else if (out.required && !out.properties) delete out.required;
  return out;
}

// ---------- request ----------
function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p?.type === 'text' || p?.type === 'input_text' ? p.text ?? '' : '')).join('');
  if (content == null) return '';
  return String(content);
}

function userParts(content: any): any[] {
  if (typeof content === 'string') return [{ text: content }];
  if (!Array.isArray(content)) return [{ text: textOf(content) }];
  const parts: any[] = [];
  for (const p of content) {
    if (p?.type === 'text' || p?.type === 'input_text') parts.push({ text: p.text ?? '' });
    else if (p?.type === 'image_url') {
      const u: string = typeof p.image_url === 'string' ? p.image_url : p.image_url?.url ?? '';
      const m = /^data:([^;,]+);base64,(.*)$/s.exec(u);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
      else if (u) parts.push({ fileData: { fileUri: u, mimeType: guessMime(u) } });
    } else if (p?.type === 'input_audio' && p.input_audio?.data) {
      parts.push({ inlineData: { mimeType: `audio/${p.input_audio.format || 'wav'}`, data: p.input_audio.data } });
    } else if (p?.type === 'file' && typeof p.file?.file_data === 'string') {
      const m = /^data:([^;,]+);base64,(.*)$/s.exec(p.file.file_data);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
  }
  return parts.length ? parts : [{ text: '' }];
}

function guessMime(u: string): string {
  const ext = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(u)?.[1]?.toLowerCase();
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' } as Record<string, string>)[ext ?? ''] ?? 'image/jpeg';
}

function toolResponse(content: any): Record<string, any> {
  const t = textOf(content);
  try {
    const j = JSON.parse(t);
    if (j && typeof j === 'object' && !Array.isArray(j)) return j;
    return { result: j };
  } catch {
    return { result: t };
  }
}

export function toGeminiRequest(body: Record<string, any>): Record<string, any> {
  const system: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: any[] }> = [];
  const push = (role: 'user' | 'model', parts: any[]) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };
  const nameById = new Map<string, string>();
  for (const m of body.messages ?? []) {
    if (m.role === 'system' || m.role === 'developer') system.push(textOf(m.content));
    else if (m.role === 'user') push('user', userParts(m.content));
    else if (m.role === 'assistant') {
      const parts: any[] = [];
      const t = textOf(m.content);
      if (t) parts.push({ text: t });
      for (const tc of m.tool_calls ?? []) {
        if (tc?.type && tc.type !== 'function') continue;
        let args: any = {};
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = { _raw: tc.function?.arguments };
        }
        nameById.set(tc.id, tc.function?.name);
        const part: any = { functionCall: { name: tc.function?.name, args } };
        const sig = tc.extra_content?.google?.thought_signature ?? recallSignature(tc.id);
        if (sig) part.thoughtSignature = sig;
        parts.push(part);
      }
      if (parts.length) push('model', parts);
    } else if (m.role === 'tool' || m.role === 'function') {
      const name = m.name ?? nameById.get(m.tool_call_id) ?? 'tool';
      push('user', [{ functionResponse: { name, response: toolResponse(m.content) } }]);
    }
  }
  const out: Record<string, any> = { contents };
  if (system.length) out.systemInstruction = { parts: [{ text: system.join('\n\n') }] };
  const gc: Record<string, any> = {};
  if (body.temperature != null) gc.temperature = body.temperature;
  if (body.top_p != null) gc.topP = body.top_p;
  if (body.top_k != null) gc.topK = body.top_k;
  const maxTok = body.max_completion_tokens ?? body.max_tokens;
  if (maxTok != null) gc.maxOutputTokens = maxTok;
  if (body.stop != null) gc.stopSequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.n != null && body.n > 1) gc.candidateCount = body.n;
  if (body.seed != null) gc.seed = body.seed;
  if (body.presence_penalty != null) gc.presencePenalty = body.presence_penalty;
  if (body.frequency_penalty != null) gc.frequencyPenalty = body.frequency_penalty;
  const rf = body.response_format;
  if (rf?.type === 'json_object') gc.responseMimeType = 'application/json';
  else if (rf?.type === 'json_schema' && rf.json_schema?.schema) {
    gc.responseMimeType = 'application/json';
    gc.responseSchema = toGeminiSchema(rf.json_schema.schema);
  }
  if (Object.keys(gc).length) out.generationConfig = gc;
  const tools = Array.isArray(body.tools) ? body.tools.filter((t: any) => t?.type === 'function' && t.function?.name) : [];
  if (tools.length) {
    out.tools = [
      {
        functionDeclarations: tools.map((t: any) => {
          const d: any = { name: t.function.name };
          if (t.function.description) d.description = t.function.description;
          const params = t.function.parameters;
          // an empty object schema is rejected by some Gemini versions: omit parameters instead
          if (params && typeof params === 'object' && (params.type !== 'object' || Object.keys(params.properties ?? {}).length)) d.parameters = toGeminiSchema(params);
          return d;
        })
      }
    ];
    const tc = body.tool_choice;
    if (tc === 'none') out.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
    else if (tc === 'required') out.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    else if (tc && typeof tc === 'object' && tc.function?.name) out.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [tc.function.name] } };
  }
  return out;
}

// ---------- response ----------
const FINISH: Record<string, string> = {
  STOP: 'stop',
  MAX_TOKENS: 'length',
  SAFETY: 'content_filter',
  RECITATION: 'content_filter',
  BLOCKLIST: 'content_filter',
  PROHIBITED_CONTENT: 'content_filter',
  SPII: 'content_filter',
  IMAGE_SAFETY: 'content_filter',
  LANGUAGE: 'stop',
  OTHER: 'stop',
  MALFORMED_FUNCTION_CALL: 'stop',
  UNEXPECTED_TOOL_CALL: 'stop'
};

function usageOf(u: any): { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null {
  if (!u || typeof u !== 'object') return null;
  const p = Number(u.promptTokenCount ?? 0) || 0;
  const c = (Number(u.candidatesTokenCount ?? 0) || 0) + (Number(u.thoughtsTokenCount ?? 0) || 0);
  return { prompt_tokens: p, completion_tokens: c, total_tokens: Number(u.totalTokenCount ?? p + c) || p + c };
}

function convertParts(parts: any[]): { text: string; reasoning: string; toolCalls: any[] } {
  let text = '';
  let reasoning = '';
  const toolCalls: any[] = [];
  for (const part of parts ?? []) {
    if (part?.functionCall) {
      const id = part.functionCall.id || newCallId();
      if (part.thoughtSignature) rememberSignature(id, part.thoughtSignature);
      const tc: any = { id, type: 'function', function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) } };
      if (part.thoughtSignature) tc.extra_content = { google: { thought_signature: part.thoughtSignature } };
      toolCalls.push(tc);
    } else if (typeof part?.text === 'string') {
      if (part.thought) reasoning += part.text;
      else text += part.text;
    }
  }
  return { text, reasoning, toolCalls };
}

export function fromGeminiResponse(json: any, requestedModel: string): any {
  const candidates: any[] = Array.isArray(json?.candidates) ? json.candidates : [];
  const choices = candidates.map((c, i) => {
    const { text, reasoning, toolCalls } = convertParts(c?.content?.parts ?? []);
    const message: any = { role: 'assistant', content: text || (toolCalls.length ? null : '') };
    if (reasoning) message.reasoning_content = reasoning;
    if (toolCalls.length) message.tool_calls = toolCalls;
    const finish = toolCalls.length ? 'tool_calls' : FINISH[c?.finishReason] ?? (c?.finishReason ? 'stop' : 'stop');
    return { index: c?.index ?? i, message, finish_reason: finish };
  });
  if (!choices.length) {
    // prompt blocked (promptFeedback.blockReason) → empty answer with content_filter
    choices.push({ index: 0, message: { role: 'assistant', content: '' }, finish_reason: json?.promptFeedback?.blockReason ? 'content_filter' : 'stop' });
  }
  const usage = usageOf(json?.usageMetadata) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  return {
    id: `chatcmpl-${json?.responseId ?? crypto.randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: requestedModel,
    choices,
    usage
  };
}

class GeminiStream implements StreamTranslator {
  private parser = new SseParser();
  private id = `chatcmpl-${crypto.randomUUID()}`;
  private created = Math.floor(Date.now() / 1000);
  private sentRole = false;
  private toolIdx = 0;
  private sawTool = false;
  private finish: string | null = null;
  private u: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null = null;
  private chars = 0;
  private done = false;
  private _error: string | null = null;

  constructor(private readonly model: string, private readonly includeUsage: boolean) {}

  private chunk(delta: any, finish: string | null = null): string {
    return sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finish }] });
  }

  private handle(data: string): string[] {
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return [];
    }
    const out: string[] = [];
    if (j?.error) {
      this._error = j.error.message ?? 'upstream error';
      out.push(sseData({ error: { message: this._error, type: 'api_error', code: j.error.status ?? null } }));
      return out;
    }
    if (j?.responseId) this.id = `chatcmpl-${j.responseId}`;
    if (!this.sentRole) {
      out.push(this.chunk({ role: 'assistant', content: '' }));
      this.sentRole = true;
    }
    const c = Array.isArray(j?.candidates) ? j.candidates[0] : null;
    if (c) {
      const { text, reasoning, toolCalls } = convertParts(c.content?.parts ?? []);
      if (reasoning) {
        this.chars += reasoning.length;
        out.push(this.chunk({ reasoning_content: reasoning }));
      }
      if (text) {
        this.chars += text.length;
        out.push(this.chunk({ content: text }));
      }
      for (const tc of toolCalls) {
        this.sawTool = true;
        this.chars += tc.function.arguments.length;
        out.push(this.chunk({ tool_calls: [{ index: this.toolIdx++, ...tc }] }));
      }
      if (c.finishReason) this.finish = FINISH[c.finishReason] ?? 'stop';
    } else if (j?.promptFeedback?.blockReason) this.finish = 'content_filter';
    const u = usageOf(j?.usageMetadata);
    if (u) this.u = u;
    return out;
  }

  private finishOut(): string[] {
    if (this.done) return [];
    this.done = true;
    const out = [this.chunk({}, this.sawTool ? 'tool_calls' : this.finish ?? 'stop')];
    if (this.includeUsage) {
      out.push(sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: this.u ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
    }
    out.push('data: [DONE]\n\n');
    return out;
  }

  push(chunk: Buffer) {
    const out: string[] = [];
    for (const ev of this.parser.push(chunk)) out.push(...this.handle(ev.data));
    return out;
  }

  end() {
    const out: string[] = [];
    for (const ev of this.parser.end()) out.push(...this.handle(ev.data));
    if (!this._error) out.push(...this.finishOut());
    return out;
  }

  usage(): Usage | null {
    return this.u ? { promptTokens: this.u.prompt_tokens, completionTokens: this.u.completion_tokens } : null;
  }

  outputChars() {
    return this.chars;
  }

  error() {
    return this._error;
  }
}

export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  label: 'Google Gemini (Native API)',
  description: 'Gemini API بومی (generateContent / streamGenerateContent) با تبدیل خودکار به فرمت OpenAI: پیام‌ها، تصویر، ابزارها (functionDeclarations)، Streaming و Embeddings',
  defaultBaseUrl: GEMINI_DEFAULT_BASE,
  requiresKey: true,
  supports: ['chat', 'embeddings'],

  buildListModels(provider, apiKey): UpstreamHttpRequest {
    const a = headers(provider, apiKey);
    return { url: url(provider, pathFor(provider, 'models', '/models'), { pageSize: '1000', ...a.query }), method: 'GET', headers: { ...a.headers, accept: 'application/json' } };
  },

  parseListModels(json): RemoteModel[] {
    const list = Array.isArray(json?.models) ? json.models : Array.isArray(json?.data) ? json.data : [];
    const out: RemoteModel[] = [];
    for (const m of list) {
      const raw: string = typeof m?.name === 'string' ? m.name : typeof m?.id === 'string' ? m.id : '';
      if (!raw) continue;
      const id = raw.replace(/^models\//, '');
      const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      const embedding = methods.length ? methods.some((x) => /embed/i.test(x)) && !methods.includes('generateContent') : /embed/i.test(id);
      if (methods.length && !embedding && !methods.includes('generateContent')) continue; // e.g. AQA / predict-only models
      out.push({
        id,
        contextLength: typeof m?.inputTokenLimit === 'number' ? m.inputTokenLimit : null,
        category: embedding ? 'embedding' : 'chat',
        caps: embedding ? { embeddings: true, streaming: false } : { streaming: true, tools: true, vision: true, json: true }
      });
    }
    return out;
  },

  buildRequest(ctx: AdapterContext, req: GatewayRequest): UpstreamHttpRequest {
    const a = headers(ctx.provider, ctx.apiKey);
    const resource = geminiResource(ctx.upstreamModel);
    if (req.endpoint === 'embeddings') {
      const input = req.json?.input;
      const texts: string[] = Array.isArray(input) ? input.map((x: any) => (typeof x === 'string' ? x : JSON.stringify(x))) : [String(input ?? '')];
      const body: any = { requests: texts.map((text) => ({ model: resource, content: { parts: [{ text }] }, ...(req.json?.dimensions ? { outputDimensionality: req.json.dimensions } : {}) })) };
      return {
        url: url(ctx.provider, pathFor(ctx.provider, 'embeddings', `/${resource}:batchEmbedContents`, resource), a.query),
        method: 'POST',
        headers: { ...a.headers, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body)
      };
    }
    if (req.endpoint !== 'chat') throw new Error(`Gemini adapter does not support ${req.endpoint}`);
    const body = withExtraBody(toGeminiRequest(req.json ?? {}), ctx.provider);
    const custom = ctx.provider.options?.paths?.chat;
    const path = req.stream
      ? `/${resource}:streamGenerateContent`
      : typeof custom === 'string' && custom.trim()
        ? pathFor(ctx.provider, 'chat', custom, resource)
        : `/${resource}:generateContent`;
    return {
      url: url(ctx.provider, path, req.stream ? { alt: 'sse', ...a.query } : a.query),
      method: 'POST',
      headers: { ...a.headers, 'content-type': 'application/json', accept: req.stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(body)
    };
  },

  transformResponse(_ctx, req, json) {
    if (req.endpoint === 'embeddings') {
      const embs: any[] = Array.isArray(json?.embeddings) ? json.embeddings : json?.embedding ? [json.embedding] : [];
      return { object: 'list', model: req.model, data: embs.map((e, index) => ({ object: 'embedding', index, embedding: e?.values ?? [] })), usage: { prompt_tokens: 0, total_tokens: 0 } };
    }
    return fromGeminiResponse(json, req.model);
  },

  extractUsage(json) {
    const u = json?.usage;
    if (!u) return null;
    return { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0 };
  },

  createStreamTranslator(_ctx, req) {
    return new GeminiStream(req.model, !!req.json?.stream_options?.include_usage);
  }
};
