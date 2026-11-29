import { EnvError, parseServerEnv, startServer, StartupError } from '@crex/server';
import pkg from '../package.json' with { type: 'json' };
import type { CliIo } from './cli';
import { MigrationError, runMigrations } from './migrate';

/** `crex migrate`: applies pending migrations. */
export async function migrate(io: CliIo): Promise<number> {
  return reportConfigErrors(io, async () => {
    await runMigrations();
    return 0;
  });
}

/** `crex serve`: applies migrations (unless disabled) and runs the server until SIGINT/SIGTERM. */
export async function serve(withMigrations: boolean, io: CliIo): Promise<number> {
  return reportConfigErrors(io, async () => {
    const env = parseServerEnv(io.env);
    if (withMigrations) await runMigrations();
    const server = await startServer(env, { version: pkg.version });
    await new Promise<void>((resolve) => {
      const stop = () => void server.close().finally(resolve);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  });
}

async function reportConfigErrors(io: CliIo, run: () => Promise<number>): Promise<number> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof EnvError ||
      error instanceof MigrationError ||
      error instanceof StartupError
    ) {
      io.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
}
