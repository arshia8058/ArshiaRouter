import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from './context.js';
import { registerGateway } from './gateway/routes.js';
import { registerAuthRoutes } from './admin/auth.js';
import { registerAdminRoutes } from './admin/routes.js';
import { HttpError } from './admin/common.js';
import { openAIError } from './router/errors.js';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join('; ');

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: ctx.config.trustProxy,
    bodyLimit: ctx.settings.general.maxRequestBodyMb * 1024 * 1024,
    keepAliveTimeout: 65_000,
    requestTimeout: 0, // long streaming responses
    return503OnClosing: true,
    forceCloseConnections: false
  });

  await app.register(cookie);

  // JSON parser that treats an empty body as {} (convenient for action endpoints) and maps bad JSON to 400
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (!text.trim()) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = new SyntaxError('Invalid JSON body') as SyntaxError & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // security headers + CORS + admin rate limiting
  app.addHook('onRequest', async (req, reply) => {
    const raw = reply.raw;
    raw.setHeader('x-content-type-options', 'nosniff');
    raw.setHeader('referrer-policy', 'no-referrer');
    raw.setHeader('x-frame-options', 'DENY');
    raw.setHeader('cross-origin-opener-policy', 'same-origin');
    raw.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');

    const url = req.url;
    if (url.startsWith('/v1/') || url === '/v1') {
      const origin = req.headers.origin;
      const allowed = ctx.settings.general.corsOrigins;
      if (origin && (allowed.includes('*') || allowed.includes(origin))) {
        raw.setHeader('access-control-allow-origin', allowed.includes('*') ? '*' : origin);
        raw.setHeader('vary', 'Origin');
        raw.setHeader('access-control-allow-headers', 'authorization, content-type, x-api-key, openai-organization, openai-project');
        raw.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        raw.setHeader('access-control-expose-headers', 'x-arshiarouter-provider, x-arshiarouter-model, x-arshiarouter-attempts, retry-after');
        raw.setHeader('access-control-max-age', '600');
      }
      if (req.method === 'OPTIONS') {
        return reply.code(origin && (allowed.includes('*') || allowed.includes(origin)) ? 204 : 403).send();
      }
      return;
    }
    if (url.startsWith('/api/')) {
      if (!ctx.ipLimiter.tryHit(`a:${req.ip}`, ctx.settings.general.adminRateLimitPerMin)) {
        reply.header('retry-after', '60');
        return reply.code(429).send({ error: 'درخواست‌های بیش از حد؛ کمی بعد تلاش کنید', code: 'rate_limited' });
      }
      return;
    }
    raw.setHeader('content-security-policy', CSP);
  });

  app.setErrorHandler((err: any, req, reply) => {
    const isGateway = req.url.startsWith('/v1');
    let status = err instanceof HttpError ? err.status : typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status < 400) status = 500;
    let message = err instanceof HttpError ? err.message : status >= 500 ? 'خطای داخلی سرور' : err.message;
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') message = isGateway ? 'Request body too large' : 'حجم درخواست بیش از حد مجاز است';
    if (err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') message = isGateway ? 'Unsupported content type' : 'نوع محتوا پشتیبانی نمی‌شود';
    if (err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err instanceof SyntaxError) {
      status = 400;
      message = isGateway ? 'Invalid JSON body' : 'بدنهٔ JSON نامعتبر است';
    }
    if (status >= 500) ctx.logs.event('error', 'http', `${req.method} ${req.url.split('?')[0]}: ${err.message}`);
    if (reply.sent || reply.raw.headersSent) return;
    if (isGateway) return reply.code(status).send(openAIError(status, message, err.code ?? null));
    return reply.code(status).send({ error: message, code: err.code ?? null });
  });

  registerGateway(app, ctx);
  registerAuthRoutes(app, ctx);
  registerAdminRoutes(app, ctx);

  app.get('/healthz', async () => ({ ok: true }));

  // ---------- panel (static SPA) ----------
  const webDir = ctx.config.webDir;
  const hasWeb = fs.existsSync(path.join(webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      index: ['index.html'],
      wildcard: true,
      cacheControl: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
        else res.setHeader('cache-control', 'no-cache');
      }
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/v1')) return reply.code(404).send(openAIError(404, `Unknown endpoint: ${req.method} ${req.url.split('?')[0]}`, 'unknown_endpoint'));
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'مسیر یافت نشد', code: 'not_found' });
    const pathOnly = req.url.split('?')[0];
    if (req.method === 'GET' && hasWeb && !pathOnly.startsWith('/assets/') && !/\.[a-z0-9]{1,8}$/i.test(pathOnly)) {
      reply.header('cache-control', 'no-cache');
      return reply.type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.code(404).type('text/plain').send(hasWeb ? 'Not found' : 'Panel is not built. Run: npm run build');
  });

  return app;
}
