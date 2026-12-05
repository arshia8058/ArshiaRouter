import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { SESSION_COOKIE, checkCsrf, parseBody, requireSession, HttpError } from './common.js';

const usernameSchema = z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9._@-]+$/, 'فقط حروف انگلیسی، عدد و . _ @ -');

function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, expiresAt: number, cookiePath: string) {
  const secure = req.protocol === 'https';
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: cookiePath,
    expires: new Date(expiresAt)
  });
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  const { auth, loginGuard, logs } = ctx;
  const cookiePath = ctx.config.basePath ? `${ctx.config.basePath}/` : '/';

  app.get('/api/auth/status', async (req) => {
    const session = auth.validateSession(req.cookies?.[SESSION_COOKIE]);
    return {
      setupRequired: !auth.hasAdmin(),
      authenticated: !!session,
      username: session?.admin.username ?? null,
      instanceName: ctx.settings.general.instanceName,
      version: ctx.config.version
    };
  });

  app.post('/api/auth/setup', async (req, reply) => {
    if (!checkCsrf(req)) throw new HttpError(403, 'درخواست از مبدأ نامعتبر');
    if (auth.hasAdmin()) throw new HttpError(409, 'راه‌اندازی اولیه قبلاً انجام شده است');
    const ipKey = `setup:${req.ip}`;
    const locked = loginGuard.lockedFor(ipKey);
    if (locked > 0) {
      reply.header('retry-after', String(Math.ceil(locked / 1000)));
      throw new HttpError(429, `تلاش‌های زیاد؛ ${Math.ceil(locked / 1000)} ثانیه دیگر تلاش کنید`);
    }
    const body = parseBody(z.object({ username: usernameSchema, password: z.string().min(1).max(256), setupToken: z.string().min(1).max(200) }), req.body);
    const r = await auth.setup(body.username, body.password, body.setupToken);
    if (!r.ok) {
      if (r.status === 403) loginGuard.fail(ipKey);
      throw new HttpError(r.status, r.error);
    }
    loginGuard.success(ipKey);
    const s = auth.createSession(r.admin.id, req.ip, String(req.headers['user-agent'] ?? ''));
    setSessionCookie(req, reply, s.token, s.expiresAt, cookiePath);
    logs.event('info', 'auth', `Initial setup completed; admin "${r.admin.username}" created`, { ip: req.ip });
    return { ok: true, username: r.admin.username };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!checkCsrf(req)) throw new HttpError(403, 'درخواست از مبدأ نامعتبر');
    const body = parseBody(z.object({ username: z.string().trim().min(1).max(60), password: z.string().min(1).max(256) }), req.body);
    const ipKey = `ip:${req.ip}`;
    const userKey = `user:${body.username.toLowerCase()}`;
    const locked = Math.max(loginGuard.lockedFor(ipKey), loginGuard.lockedFor(userKey));
    if (locked > 0) {
      reply.header('retry-after', String(Math.ceil(locked / 1000)));
      throw new HttpError(429, `به دلیل تلاش‌های ناموفق متعدد، ورود تا ${Math.ceil(locked / 1000)} ثانیه دیگر قفل است`);
    }
    const admin = await auth.verifyCredentials(body.username, body.password);
    if (!admin) {
      loginGuard.fail(ipKey);
      loginGuard.fail(userKey);
      logs.event('warn', 'auth', `Failed login for "${body.username.slice(0, 40)}"`, { ip: req.ip });
      throw new HttpError(401, 'نام کاربری یا رمز عبور نادرست است');
    }
    loginGuard.success(ipKey);
    loginGuard.success(userKey);
    const s = auth.createSession(admin.id, req.ip, String(req.headers['user-agent'] ?? ''));
    setSessionCookie(req, reply, s.token, s.expiresAt, cookiePath);
    logs.event('info', 'auth', `Admin "${admin.username}" logged in`, { ip: req.ip });
    return { ok: true, username: admin.username };
  });

  app.register(async (scope) => {
    scope.addHook('preHandler', requireSession(ctx));

    scope.post('/api/auth/logout', async (req, reply) => {
      auth.destroySession(req.session!.idHash);
      reply.clearCookie(SESSION_COOKIE, { path: cookiePath });
      return { ok: true };
    });

    scope.get('/api/auth/me', async (req) => ({
      username: req.session!.admin.username,
      createdAt: req.session!.admin.createdAt,
      passwordChangedAt: req.session!.admin.passwordChangedAt,
      sessionExpiresAt: req.session!.expiresAt
    }));

    scope.post('/api/auth/password', async (req) => {
      const body = parseBody(z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) }), req.body);
      const err = await auth.changePassword(req.session!.admin.id, body.currentPassword, body.newPassword);
      if (err) throw new HttpError(400, err);
      auth.destroyOtherSessions(req.session!.admin.id, req.session!.idHash);
      logs.event('info', 'auth', `Admin "${req.session!.admin.username}" changed password; other sessions revoked`);
      return { ok: true };
    });

    scope.get('/api/auth/sessions', async (req) => ({
      current: req.session!.idHash.slice(0, 12),
      items: auth.listSessions(req.session!.admin.id)
    }));

    scope.post('/api/auth/sessions/revoke-others', async (req) => {
      auth.destroyOtherSessions(req.session!.admin.id, req.session!.idHash);
      return { ok: true };
    });
  });
}
