#!/usr/bin/env node
import { EnvError, parseServerEnv, startServer } from '@crex/server';
import pkg from '../package.json' with { type: 'json' };
import { parseCommand, USAGE, UsageError, type Command } from './args';
import { MigrationError, runMigrations } from './migrate';

async function run(command: Command): Promise<number> {
  switch (command.name) {
    case 'help':
      console.log(USAGE);
      return 0;
    case 'version':
      console.log(pkg.version);
      return 0;
    case 'migrate':
      await runMigrations();
      return 0;
    case 'review':
      console.error('`crex review` is not implemented yet (milestone M1).');
      return 2;
    case 'serve': {
      const env = parseServerEnv(process.env);
      if (command.migrate) await runMigrations();
      const server = await startServer(env, pkg.version);
      await new Promise<void>((resolve) => {
        const stop = () => void server.close().finally(resolve);
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return 0;
    }
  }
}

try {
  process.exitCode = await run(parseCommand(process.argv.slice(2)));
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else if (error instanceof EnvError || error instanceof MigrationError) {
    console.error(error.message);
    process.exitCode = 1;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
}
