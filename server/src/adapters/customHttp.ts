import crypto from 'node:crypto';
import type { AdapterContext, GatewayRequest, ProviderAdapter, RemoteModel, StreamTranslator, UpstreamHttpRequest, Usage } from './types.js';
import { SseParser, sseData } from './sse.js';
import { applyAuth, buildUrl, customHeaders } from './common.js';
import { getPath, validatePathExpr } from './jsonpath.js';
import type { CustomHttpConfig, Provider } from '../types.js';

/**
 * Custom HTTP adapter: for APIs that are neither OpenAI- nor Anthropic-shaped.
 * The admin supplies a JSON request template with {{placeholders}} and JSONPath-like
 * paths that map the upstream response back to the internal (OpenAI) format.
 * Nothing here uses eval: templates are parsed as JSON and walked; paths are tokenised.
 */

export const PLACEHOLDERS = ['model', 'messages', 'prompt', 'system', 'conversation', 'max_tokens', 'temperature', 'top_p', 'stream', 'stop', 'user'] as const;

export const DEFAULT_TEMPLATE = '{\n  "model": "{{model}}",\n  "messages": "{{messages}}",\n  "max_tokens": "{{max_tokens}}",\n  "temperature": "{{temperature}}",\n  "stream": "{{stream}}"\n}';

function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text ?? '' : '')).join('');
  return content == null ? '' : String(content);
}

/** Values available to the template for one gateway request. Undefined = key removed. */
export function templateVars(body: Record<string, any>, model: string, stream: boolean): Record<string, any> {
  const msgs: any[] = Array.isArray(body.messages) ? body.messages : [];
  const simple = msgs.map((m) => ({ role: m.role, content: textOf(m.content) }));
  const lastUser = [...simple].reverse().find((m) => m.role === 'user');
  const system = simple.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => m.content).join('\n');
  return {
    model,
    messages: simple,
    prompt: lastUser?.content ?? (typeof body.prompt === 'string' ? body.prompt : ''),
    system: system || undefined,
    conversation: simple.map((m) => `${m.role}: ${m.content}`).join('\n'),
    max_tokens: body.max_completion_tokens ?? body.max_tokens,
    temperature: body.temperature,
    top_p: body.top_p,
    stream,
    stop: body.stop,
    user: body.user
  };
}

const WHOLE = /^\{\{\s*([a-z_]+)\s*\}\}$/;
const INLINE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const REMOVE = Symbol('remove');

function render(node: any, vars: Record<string, any>): any {
  if (typeof node === 'string') {
    const w = WHOLE.exec(node);
    if (w) {
      if (!(w[1] in vars)) throw new Error(`Placeholder ناشناخته: {{${w[1]}}}`);
      const v = vars[w[1]];
      return v === undefined ? REMOVE : v;
    }
    return node.replace(INLINE, (_m, k: string) => {
      if (!(k in vars)) throw new Error(`Placeholder ناشناخته: {{${k}}}`);
      const v = vars[k];
      return v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(node)) return node.map((n) => render(n, vars)).filter((n) => n !== REMOVE);
  if (node && typeof node === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(node)) {
      const r = render(v, vars);
      if (r !== REMOVE) out[k] = r;
    }
    return out;
  }
  return node;
}

export function renderTemplate(template: string, vars: Record<string, any>): any {
  let parsed: any;
  try {
    parsed = JSON.parse(template);
  } catch (e) {
    throw new Error(`قالب درخواست JSON معتبر نیست: ${(e as Error).message}`);
  }
  const r = render(parsed, vars);
  return r === REMOVE ? {} : r;
}

/** Static validation used by the admin API. Returns a list of human-readable problems. */
export function validateCustomConfig(c: CustomHttpConfig | undefined): string[] {
  const errs: string[] = [];
  if (!c) return ['تنظیمات Custom HTTP لازم است'];
  if (!c.requestTemplate?.trim()) errs.push('قالب درخواست (Request template) خالی است');
  else {
    try {
      const parsed = JSON.parse(c.requestTemplate);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) errs.push('قالب درخواست باید یک شیء JSON باشد');
      const raw = c.requestTemplate.match(/\{\{\s*([a-z_]+)\s*\}\}/g) ?? [];
      for (const p of raw) {
        const name = p.replace(/[{}\s]/g, '');
        if (!(PLACEHOLDERS as readonly string[]).includes(name)) errs.push(`Placeholder ناشناخته: ${p}`);
      }
    } catch (e) {
      errs.push(`قالب درخواست JSON معتبر نیست: ${(e as Error).message}`);
    }
  }
  if (!c.response?.content?.trim()) errs.push('مسیر محتوای پاسخ (content path) لازم است');
  const paths: Array<[string, string | undefined]> = [
    ['content', c.response?.content], ['finishReason', c.response?.finishReason], ['promptTokens', c.response?.promptTokens],
    ['completionTokens', c.response?.completionTokens], ['model', c.response?.model], ['error', c.response?.error],
    ['modelsList', c.models?.listPath], ['modelId', c.models?.idField], ['streamDelta', c.stream?.deltaPath],
    ['streamFinish', c.stream?.finishReasonPath], ['streamPromptTokens', c.stream?.promptTokensPath], ['streamCompletionTokens', c.stream?.completionTokensPath]
  ];
  for (const [name, p] of paths) {
    const e = validatePathExpr(p);
    if (e) errs.push(`${name}: ${e}`);
  }
  if (c.stream?.mode && c.stream.mode !== 'none' && !c.stream.deltaPath?.trim()) errs.push('برای Streaming مسیر delta لازم است');
  return errs;
}

function cfg(p: Provider): CustomHttpConfig {
  const c = p.options?.custom;
  if (!c) throw new Error('این Provider تنظیمات Custom HTTP ندارد');
  return c;
}

function streamingEnabled(p: Provider): boolean {
  const m = p.options?.custom?.stream?.mode;
  return m === 'sse' || m === 'ndjson';
}

function str(v: any): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(str).join('');
  return JSON.stringify(v);
}

function num(v: any): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function mapFinish(v: any): string {
  const s = String(v ?? '').toLowerCase();
  if (!s) return 'stop';
  if (/(length|max|token)/.test(s)) return 'length';
  if (/(tool|function)/.test(s)) return 'tool_calls';
  if (/(filter|safety|block)/.test(s)) return 'content_filter';
  return 'stop';
}

function headers(p: Provider, apiKey: string, accept: string): { h: Record<string, string>; q: Record<string, string> } {
  const auth = applyAuth(p, apiKey, 'bearer');
  return { h: { ...customHeaders(p), ...auth.headers, accept }, q: auth.query };
}

/** Converts SSE or NDJSON upstream chunks into OpenAI chat.completion.chunk SSE. */
class CustomStream implements StreamTranslator {
  private sse = new SseParser();
  private lineBuf = '';
  private decoder = new TextDecoder();
  private chars = 0;
  private _usage: Usage | null = null;
  private _error: string | null = null;
  private finish: string | null = null;
  private sentRole = false;
  private done = false;
  private readonly id = `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  private readonly created = Math.floor(Date.now() / 1000);

  constructor(private readonly c: CustomHttpConfig, private readonly model: string) {}

  private chunk(delta: Record<string, any>, finish: string | null = null): string {
    return sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finish }] });
  }

  private handle(data: string, out: string[]) {
    const s = this.c.stream!;
    const doneVal = s.doneValue ?? '[DONE]';
    if (this.done) return;
    if (data.trim() === doneVal) {
      this.done = true;
      return;
    }
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    const err = getPath(j, this.c.response?.error || 'error');
    if (err) {
      this._error = typeof err === 'string' ? err : err?.message ?? JSON.stringify(err).slice(0, 300);
      // tell the client the stream failed (no failover is possible once bytes were sent)
      out.push(sseData({ error: { message: this._error, type: 'api_error', code: null } }));
      this.done = true;
      return;
    }
    const delta = str(getPath(j, s.deltaPath));
    if (!this.sentRole) {
      out.push(this.chunk({ role: 'assistant', content: '' }));
      this.sentRole = true;
    }
    if (delta) {
      this.chars += delta.length;
      out.push(this.chunk({ content: delta }));
    }
    const f = s.finishReasonPath ? getPath(j, s.finishReasonPath) : undefined;
    if (f !== undefined && f !== null && f !== false && f !== '') this.finish = mapFinish(f === true ? 'stop' : f);
    const pt = num(getPath(j, s.promptTokensPath));
    const ct = num(getPath(j, s.completionTokensPath));
    if (pt !== null || ct !== null) this._usage = { promptTokens: pt ?? this._usage?.promptTokens ?? 0, completionTokens: ct ?? this._usage?.completionTokens ?? 0 };
  }

  push(chunk: Buffer): Array<string | Buffer> {
    const out: string[] = [];
    if (this.c.stream?.mode === 'ndjson') {
      this.lineBuf += this.decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = this.lineBuf.indexOf('\n')) !== -1) {
        const line = this.lineBuf.slice(0, i).trim();
        this.lineBuf = this.lineBuf.slice(i + 1);
        if (line) this.handle(line, out);
      }
    } else for (const ev of this.sse.push(chunk)) this.handle(ev.data, out);
    return out;
  }

  end(): Array<string | Buffer> {
    const out: string[] = [];
    if (this.c.stream?.mode === 'ndjson') {
      const rest = (this.lineBuf + this.decoder.decode()).trim();
      this.lineBuf = '';
      if (rest) this.handle(rest, out);
    } else for (const ev of this.sse.end()) this.handle(ev.data, out);
    if (this._error) return out;
    if (!this.sentRole) out.push(this.chunk({ role: 'assistant', content: '' }));
    out.push(this.chunk({}, this.finish ?? 'stop'));
    if (this._usage) {
      const u = this._usage;
      out.push(sseData({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: { prompt_tokens: u.promptTokens, completion_tokens: u.completionTokens, total_tokens: u.promptTokens + u.completionTokens } }));
    }
    out.push('data: [DONE]\n\n');
    return out;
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

/** Convert one upstream JSON response to an OpenAI chat.completion. */
export function mapCustomResponse(c: CustomHttpConfig, json: any, fallbackModel: string): any {
  const r = c.response ?? ({} as CustomHttpConfig['response']);
  const err = getPath(json, r.error || 'error');
  const contentRaw = getPath(json, r.content);
  if (err && (contentRaw === undefined || contentRaw === null)) {
    throw new Error(`Upstream error: ${typeof err === 'string' ? err : err?.message ?? JSON.stringify(err).slice(0, 300)}`);
  }
  if (contentRaw === undefined) throw new Error(`مسیر محتوا «${r.content}» در پاسخ پیدا نشد`);
  const content = str(contentRaw);
  const pt = num(getPath(json, r.promptTokens));
  const ct = num(getPath(json, r.completionTokens));
  const model = getPath(json, r.model);
  const out: any = {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: typeof model === 'string' && model ? model : fallbackModel,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: mapFinish(getPath(json, r.finishReason)) }]
  };
  if (pt !== null || ct !== null) out.usage = { prompt_tokens: pt ?? 0, completion_tokens: ct ?? 0, total_tokens: (pt ?? 0) + (ct ?? 0) };
  return out;
}

export const customHttpAdapter: ProviderAdapter = {
  id: 'custom-http',
  label: 'Custom HTTP',
  description: 'هر API دلخواه با قالب درخواست JSON و نگاشت پاسخ (JSONPath) — برای سرویس‌هایی که سازگار با OpenAI/Anthropic نیستند',
  requiresKey: false,
  supports: ['chat'],

  canListModels(provider) {
    return !!provider.options?.paths?.models?.trim();
  },

  buildListModels(provider, apiKey): UpstreamHttpRequest {
    const { h, q } = headers(provider, apiKey, 'application/json');
    return { url: buildUrl(provider, 'models', '/models', q), method: 'GET', headers: h };
  },

  parseListModels(json, provider?: Provider): RemoteModel[] {
    const m = provider?.options?.custom?.models;
    let list: any = m?.listPath ? getPath(json, m.listPath) : Array.isArray(json) ? json : json?.data ?? json?.models;
    if (!Array.isArray(list)) list = [];
    const out: RemoteModel[] = [];
    for (const item of list) {
      const id = typeof item === 'string' ? item : str(getPath(item, m?.idField || 'id') ?? item?.name ?? item?.model);
      if (id) out.push({ id, category: 'chat', caps: { streaming: true } });
    }
    return out;
  },

  isStreamResponse(ctx, req) {
    return req.stream && streamingEnabled(ctx.provider);
  },

  buildRequest(ctx: AdapterContext, req: GatewayRequest): UpstreamHttpRequest {
    if (req.endpoint !== 'chat') throw new Error(`Custom HTTP provider فقط chat/completions را پشتیبانی می‌کند (${req.endpoint})`);
    const c = cfg(ctx.provider);
    const stream = req.stream && streamingEnabled(ctx.provider);
    let body = renderTemplate(c.requestTemplate, templateVars(req.json ?? {}, ctx.upstreamModel, stream));
    const extra = ctx.provider.options?.extraBody;
    if (extra && typeof extra === 'object' && !Array.isArray(extra) && body && typeof body === 'object' && !Array.isArray(body)) body = { ...extra, ...body };
    const { h, q } = headers(ctx.provider, ctx.apiKey, stream ? (c.stream?.mode === 'ndjson' ? 'application/x-ndjson, application/json' : 'text/event-stream') : 'application/json');
    return {
      url: buildUrl(ctx.provider, 'chat', '/chat/completions', q, ctx.upstreamModel),
      method: 'POST',
      headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    };
  },

  transformResponse(ctx, _req, json) {
    return mapCustomResponse(cfg(ctx.provider), json, ctx.upstreamModel);
  },

  extractUsage(json) {
    const u = json?.usage;
    return u ? { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0 } : null;
  },

  createStreamTranslator(ctx) {
    return new CustomStream(cfg(ctx.provider), ctx.upstreamModel);
  }
};
