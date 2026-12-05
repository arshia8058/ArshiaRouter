/**
 * Entry point. Decides, before any server code is loaded, whether this process is
 *  - the rollback CLI (`node index.js --rollback`),
 *  - the update supervisor (release bundle default; see update/supervisor.ts), or
 *  - the server itself (dev, tests, Passenger, ARSHIA_SUPERVISOR=0, or the supervised child).
 * The server module is imported lazily so the supervisor stays small.
 */
import { runRollbackCli, runSupervisor, shouldSupervise } from './update/supervisor.js';

if (process.argv.includes('--rollback')) {
  process.exitCode = runRollbackCli(process.argv);
} else if (shouldSupervise()) {
  runSupervisor();
} else {
  import('./main.js')
    .then((m) => m.startServer())
    .catch((err) => {
      console.error('[ArshiaRouter] failed to load the server:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
