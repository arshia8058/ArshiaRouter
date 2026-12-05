import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { buildApp } from './app.js';

async function main() {
  const config = loadConfig();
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

  await app.listen({ port: config.port, host: config.host });
  ctx.logs.event('info', 'process', `ArshiaRouter ${config.version} listening on http://${config.host}:${config.port} (data: ${config.dataDir})`);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
