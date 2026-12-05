import { Agent, request } from 'undici';
import type { Dispatcher } from 'undici';
import net from 'node:net';
import { createSafeLookup, isAlwaysBlockedAddress, isPrivateAddress, SsrfError } from '../security/ssrf.js';
import type { UpstreamHttpRequest } from '../adapters/types.js';

export interface HttpOptions {
  headersTimeoutMs: number;
  bodyTimeoutMs: number;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Dispatcher.ResponseData['body'];
}

/** Shared keep-alive HTTP client with SSRF-safe DNS resolution. */
export class HttpClient {
  private agent: Agent;
  private connectTimeout: number;

  constructor(private readonly allowPrivate: () => boolean, connectTimeoutMs = 10_000) {
    this.connectTimeout = connectTimeoutMs;
    this.agent = this.makeAgent();
  }

  private makeAgent(): Agent {
    return new Agent({
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 120_000,
      connections: 256,
      pipelining: 1,
      connect: {
        timeout: this.connectTimeout,
        lookup: createSafeLookup(this.allowPrivate) as any
      }
    });
  }

  setConnectTimeout(ms: number) {
    if (ms === this.connectTimeout) return;
    this.connectTimeout = ms;
    const old = this.agent;
    this.agent = this.makeAgent();
    old.close().catch(() => undefined);
  }

  async send(req: UpstreamHttpRequest, opts: HttpOptions): Promise<HttpResponse> {
    // IP literals bypass DNS lookup, so check them here (hostnames are checked in the safe lookup)
    const host = new URL(req.url).hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && (isAlwaysBlockedAddress(host) || (!this.allowPrivate() && isPrivateAddress(host)))) {
      const e = new SsrfError(`Blocked connection to private address ${host}`) as SsrfError & { code: string };
      e.code = 'ESSRF';
      throw e;
    }
    const res = await request(req.url, {
      method: req.method,
      headers: { 'user-agent': 'ArshiaRouter/1.0', ...req.headers },
      body: req.body,
      dispatcher: this.agent,
      headersTimeout: opts.headersTimeoutMs,
      bodyTimeout: opts.bodyTimeoutMs,
      signal: opts.signal,
      maxRedirections: 0
    } as any);
    return { status: res.statusCode, headers: res.headers, body: res.body };
  }

  async close() {
    await this.agent.close();
  }
}

/** Read a body as text with a size cap (for error bodies / model lists). */
export async function readText(body: HttpResponse['body'], maxBytes = 2 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > maxBytes) {
      body.destroy();
      break;
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readBuffer(body: HttpResponse['body'], maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > maxBytes) {
      body.destroy();
      throw new Error('Upstream response too large');
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
