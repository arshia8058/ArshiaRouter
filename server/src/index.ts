import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { buildApp } from './app.js';
import { loadNodeSqlite } from './db/driver.js';
import { loadDotEnv } from './runtime.js';

async function main() {
  loadDotEnv();
  const config = loadConfig();
  if (config.dbDriver === 'sqljs' || (config.dbDriver === 'auto' && !loadNodeSqlite())) {
    console.log(`[db] node:sqlite در Node ${process.version} در دسترس نیست؛ از درایور sql.js (WASM) استفاده می‌شود.`);
  }
  const ctx = await createContext(config);
  const app = await buildApp(ctx);

  ctx.healthChecker.start();

  // periodic maintenance: sweep memory structures, prune old logs and sessions
  const sweep = setInterval(() => {
    ctx.engine.sweep();
    ctx.apiKeys.sweep();
    ctx.ipLimiter.sweep();
    ctx.loginGuard.sweep();
  }, 60_000);
  sweep.unref();
  const prune = () => {
    try {
      ctx.logs.flush();
      const r = ctx.logs.prune(ctx.settings.general.logRetentionDays, ctx.settings.general.eventRetentionDays);
      ctx.auth.pruneSessions();
      if (r.requests || r.events) ctx.logs.event('info', 'maintenance', `Pruned ${r.requests} request logs and ${r.events} events`);
    } catch (e) {
      ctx.logs.event('error', 'maintenance', `Prune failed: ${(e as Error).message}`);
    }
  };
  prune();
  const pruneTimer = setInterval(prune, 3600_000);
  pruneTimer.unref();

  process.on('unhandledRejection', (reason) => {
    ctx.logs.event('error', 'process', `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
  });
  process.on('uncaughtException', (err) => {
    ctx.logs.event('error', 'process', `Uncaught exception: ${err.message}`);
    ctx.logs.flush();
    try {
      ctx.db.flush();
    } catch {
      /* ignore */
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.logs.event('info', 'process', `Received ${signal}, shutting down gracefully…`);
    clearInterval(sweep);
    clearInterval(pruneTimer);
    const force = setTimeout(() => {
      console.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, 15_000);
    force.unref();
    try {
      await app.close(); // stops accepting, waits for in-flight requests
    } catch {
      /* ignore */
    }
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGHUP', () => void shutdown('SIGHUP'));

  if (config.socketPath) {
    await app.listen({ path: config.socketPath });
  } else {
    await app.listen({ port: config.port, host: config.host });
  }
  const where = config.socketPath ? `socket ${config.socketPath}` : `http://${config.host}:${config.port}`;
  ctx.logs.event(
    'info',
    'process',
    `ArshiaRouter ${config.version} listening on ${where}${config.basePath || '/'} (Node ${process.version}, db: ${ctx.db.driver === 'node' ? 'node:sqlite' : 'sql.js'}, data: ${config.dataDir})`
  );
}

main().catch((err) => {
  console.error('\n[ArshiaRouter] خطا در راه‌اندازی برنامه:');
  console.error(err instanceof Error ? err.message : err);
  if (err instanceof Error && err.stack && process.env.LOG_LEVEL === 'debug') console.error(err.stack);
  process.exit(1);
});
