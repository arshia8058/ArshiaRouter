import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { buildApp } from './app.js';
import { loadNodeSqlite } from './db/driver.js';
import { loadDotEnv } from './runtime.js';
import { detectPlatform, resolvePublicUrl, resolveStatic, type PublicUrl } from './services/publicurl.js';
import { bannerLines, listeningLines, localUrlFor, readyLines, sourceLabel } from './startup.js';
import type { AddressInfo } from 'node:net';
import { RESTART_EXIT_CODE } from './update/files.js';
import { READY_MESSAGE } from './update/supervisor.js';

const print = (lines: string[]) => console.log(lines.join('\n'));

async function main() {
  const supervised = process.env.ARSHIA_SUPERVISED === '1' && typeof process.send === 'function';
  const hadServerPort = !!process.env.SERVER_PORT?.trim();
  const fromFile = loadDotEnv();
  // A PORT written in .env must not override the port the hosting panel allocated (Pterodactyl SERVER_PORT).
  let droppedFilePort: string | null = null;
  if (fromFile.includes('PORT') && hadServerPort && process.env.PORT?.trim() !== process.env.SERVER_PORT?.trim()) {
    droppedFilePort = process.env.PORT ?? '';
    delete process.env.PORT;
  }
  const config = loadConfig();
  print(bannerLines(config.version));
  if (droppedFilePort !== null) {
    console.log(`[startup] PORT=${droppedFilePort} در فایل .env نادیده گرفته شد چون هاست SERVER_PORT=${process.env.SERVER_PORT} داده است.`);
    console.log(`[startup] Ignored PORT=${droppedFilePort} from .env because the host set SERVER_PORT=${process.env.SERVER_PORT}.`);
  }
  if (config.dbDriver === 'sqljs' || (config.dbDriver === 'auto' && !loadNodeSqlite())) {
    console.log(`[db] node:sqlite در Node ${process.version} در دسترس نیست؛ از درایور sql.js (WASM) استفاده می‌شود.`);
  }
  const ctx = await createContext(config);
  const app = await buildApp(ctx);

  ctx.healthChecker.start();
  const updateResult = ctx.updates.onBoot();
  if (updateResult) console.log(`[update] ${updateResult.message}`);

  // periodic maintenance: sweep memory structures, prune old logs and sessions
  const sweep = setInterval(() => {
    ctx.engine.sweep();
    ctx.apiKeys.sweep();
    ctx.ipLimiter.sweep();
    ctx.loginGuard.sweep();
  }, 60_000);
  sweep.unref();
  ctx.maintenance.start();
  ctx.updates.start();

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
  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.logs.event('info', 'process', `Received ${signal}, shutting down gracefully…`);
    clearInterval(sweep);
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
    process.exit(exitCode);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGHUP', () => void shutdown('SIGHUP'));
  // in-panel update: close gracefully, then let the supervisor (exit 75) or the host (exit 0) start the new version
  ctx.updates.setRestartHandler(() => void shutdown('update-restart', supervised ? RESTART_EXIT_CODE : 0));
  if (supervised) process.on('disconnect', () => void shutdown('supervisor-exit'));

  // 1) listen first — nothing below may delay the port opening
  if (config.socketPath) {
    await app.listen({ path: config.socketPath });
  } else {
    await app.listen({ port: config.port, host: config.host });
  }
  const addr = app.server.address();
  const actualPort = config.socketPath ? null : typeof addr === 'object' && addr ? (addr as AddressInfo).port : config.port;
  ctx.listenPort = actualPort ?? undefined;
  if (supervised) process.send!({ type: READY_MESSAGE, version: config.version });
  const platform = detectPlatform();
  print(listeningLines(config, actualPort, platform));

  // 2) then work out the public address (env → host IP → saved → discovery, max ~3.5 s) and print it
  let resolved: PublicUrl | null = null;
  try {
    resolved = config.socketPath
      ? resolveStatic({ port: undefined, basePath: config.basePath, savedOrigin: ctx.publicUrl.savedOrigin })
      : await resolvePublicUrl({ port: actualPort ?? undefined, basePath: config.basePath, savedOrigin: ctx.publicUrl.savedOrigin });
  } catch {
    resolved = null;
  }
  // an admin may already have opened the panel during discovery; a learned origin beats discovery/fallback
  const cur = ctx.publicUrl.value;
  if (resolved && (!cur || !['discovered', 'fallback', 'saved'].includes(resolved.source))) ctx.publicUrl.set(resolved);
  const shown = ctx.publicUrl.value;
  print(
    readyLines({
      config,
      publicUrl: shown,
      localUrl: actualPort ? localUrlFor(config, actualPort) : null,
      setupToken: ctx.auth.currentSetupToken(),
      setupTokenFile: ctx.auth.setupTokenFile,
      dbLabel: ctx.db.driver === 'node' ? 'node:sqlite' : 'sql.js (WASM)'
    })
  );
  ctx.logs.event(
    'info',
    'process',
    `ArshiaRouter ${config.version} started — panel: ${shown?.panelUrl ?? `socket ${config.socketPath}`}${shown ? ` (${sourceLabel(shown.source)})` : ''}, port: ${actualPort ?? 'socket'} (${config.socketPath ? 'socket' : config.portSource}), Node ${process.version}`
  );
}
export function startServer() {
  main().catch((err) => {
    console.error('\n[ArshiaRouter] خطا در راه‌اندازی برنامه:');
    console.error(err instanceof Error ? err.message : err);
    if (err instanceof Error && err.stack && process.env.LOG_LEVEL === 'debug') console.error(err.stack);
    process.exit(1);
  });
}
