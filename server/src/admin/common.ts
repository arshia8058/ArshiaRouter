import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeAny, z } from 'zod';
import type { AppContext } from '../context.js';
import type { SessionInfo } from '../services/auth.js';
import { originFromRequest } from '../services/publicurl.js';

export const SESSION_COOKIE = 'ar_session';
export const CSRF_HEADER = 'x-arshia-csrf';

declare module 'fastify' {
  interface FastifyRequest {
    session?: SessionInfo;
  }
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export function parseBody<S extends ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const msg = r.error.issues
      .slice(0, 4)
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('، ');
    throw new HttpError(400, `ورودی نامعتبر — ${msg}`);
  }
  return r.data;
}

export function idParam(req: FastifyRequest): number {
  const id = Number((req.params as any).id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'شناسه نامعتبر است');
  return id;
}

/** Same-origin / CSRF protection for state-changing admin requests. */
export function checkCsrf(req: FastifyRequest): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers[CSRF_HEADER] !== '1') return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const o = new URL(origin);
      if (o.host !== req.host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function requireSession(ctx: AppContext) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    const session = ctx.auth.validateSession(token);
    if (!session) return reply.code(401).send({ error: 'نشست معتبر نیست؛ دوباره وارد شوید', code: 'unauthorized' });
    if (!checkCsrf(req)) return reply.code(403).send({ error: 'درخواست از مبدأ نامعتبر', code: 'csrf' });
    req.session = session;
    // Learn the public origin from the admin's own (authenticated) browser visit.
    try {
      if (ctx.publicUrl.learn(originFromRequest(req.headers, req.protocol))) {
        ctx.logs.event('info', 'network', `Public address learned from admin visit: ${ctx.publicUrl.savedOrigin}`);
      }
    } catch {
      /* never block a request on this */
    }
  };
}
