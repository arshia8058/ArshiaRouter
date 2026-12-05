import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError, parseBody, requireSession } from './common.js';
import { SlidingWindowLimiter } from '../security/ratelimit.js';
import { UpdateError } from '../update/zip.js';
import { MAX_PACKAGE_BYTES } from '../update/github.js';

/** Admin API of the in-panel updater: /api/admin/update/* (session + CSRF protected, rate limited, audited). */
export function registerUpdateRoutes(app: FastifyInstance, ctx: AppContext) {
  const u = ctx.updates;
  const limiter = new SlidingWindowLimiter(10 * 60_000);
  const limit = (req: FastifyRequest, bucket: string, max: number) => {
    if (!limiter.tryHit(`${bucket}:${req.ip}`, max)) throw new HttpError(429, 'درخواست‌های به‌روزرسانی بیش از حد؛ چند دقیقه بعد دوباره تلاش کنید.');
  };
  const wrap = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof UpdateError) throw new HttpError(e.status, e.message, { code: e.code });
      throw e;
    }
  };

  app.register(async (scope) => {
    // onRequest (not preHandler): reject unauthenticated uploads before a large body is read
    scope.addHook('onRequest', requireSession(ctx));
    scope.addHook('onSend', async (_req, reply, payload) => {
      reply.header('cache-control', 'no-store');
      return payload;
    });
    // raw ZIP upload (encapsulated: only this scope accepts these content types)
    scope.addContentTypeParser(['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_PACKAGE_BYTES }, (_req, body, done) =>
      done(null, body)
    );
    scope.setErrorHandler((err: any, _req, reply) => {
      const status = err instanceof HttpError ? err.status : err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 413 : typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500;
      const message =
        err instanceof HttpError
          ? err.message
          : status === 413
            ? `حجم فایل بیش از ${Math.round(MAX_PACKAGE_BYTES / 1048576)}MB است.`
            : status === 415
              ? 'نوع محتوا پشتیبانی نمی‌شود'
              : status >= 500
                ? 'خطای داخلی سرور'
                : err.message;
      if (status >= 500) ctx.logs.event('error', 'update', `Updater API error: ${err.message}`);
      const code = err instanceof HttpError ? ((err.details as any)?.code ?? null) : (err.code ?? null);
      return reply.code(status).send({ error: message, code });
    });

    scope.get('/api/admin/update/status', async () => u.status());

    scope.put('/api/admin/update/config', async (req) => {
      const body = parseBody(
        z.object({
          repo: z.string().trim().max(140).optional(),
          token: z.string().max(400).nullable().optional(),
          autoCheck: z.boolean().optional()
        }),
        req.body
      );
      limit(req, 'cfg', 30);
      return wrap(() => ({ ok: true, config: u.updateConfig(body) }));
    });

    scope.post('/api/admin/update/check', async (req) => {
      limit(req, 'check', 30);
      return wrap(async () => {
        await u.check();
        return u.status();
      });
    });

    scope.post('/api/admin/update/install', async (req) => {
      const body = parseBody(z.object({ version: z.string().max(64).optional(), force: z.boolean().optional() }), req.body);
      limit(req, 'install', 6);
      return wrap(() => u.startGithubInstall(body));
    });

    scope.post('/api/admin/update/upload', { bodyLimit: MAX_PACKAGE_BYTES }, async (req) => {
      limit(req, 'install', 6);
      const q = req.query as Record<string, string | undefined>;
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'فایل ZIP را با Content-Type: application/zip ارسال کنید.');
      return wrap(() => u.startUploadInstall(req.body as Buffer, { force: q.force === '1' || q.force === 'true' }));
    });

    scope.post('/api/admin/update/rollback', async (req) => {
      const body = parseBody(z.object({ backupId: z.string().min(1).max(120) }), req.body);
      limit(req, 'install', 6);
      return wrap(() => {
        try {
          return u.startRollback(body.backupId);
        } catch (e) {
          if (e instanceof UpdateError) throw e;
          throw new UpdateError('bad_backup', (e as Error).message, 400);
        }
      });
    });

    scope.post('/api/admin/update/dismiss', async () => {
      u.dismissResult();
      return { ok: true };
    });
  });
}
