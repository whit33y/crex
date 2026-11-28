import { parseArgs } from 'node:util';

export type Command =
  | { name: 'serve'; migrate: boolean }
  | { name: 'migrate' }
  | { name: 'review' }
  | { name: 'version' }
  | { name: 'help' };

export const USAGE = `Usage: crex <command> [options]

Commands:
  serve [--no-migrate]   Start the server (API, webhooks, UI). Applies migrations first.
  migrate                Apply pending database migrations.
  review                 Run a one-off review in CI (available from milestone M1).
  version                Print the version.
  help                   Show this help.`;

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export function parseCommand(argv: string[]): Command {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      'no-migrate': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });

  if (values.help) return { name: 'help' };
  if (values.version) return { name: 'version' };

  const [name = 'help', ...rest] = positionals;
  if (rest.length > 0) throw new UsageError(`Unexpected arguments: ${rest.join(' ')}`);

  switch (name) {
    case 'serve':
      return { name, migrate: !values['no-migrate'] };
    case 'migrate':
    case 'review':
    case 'version':
    case 'help':
      return { name };
    default:
      throw new UsageError(`Unknown command: ${name}`);
  }
}
