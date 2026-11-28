import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

export interface ReviewTarget {
  owner: string;
  name: string;
  pr: number;
}

export type Command =
  | { name: 'serve'; migrate: boolean }
  | { name: 'migrate' }
  | { name: 'review'; target?: ReviewTarget; dryRun: boolean }
  | { name: 'version' }
  | { name: 'help' };

export const USAGE = `Usage: crex <command> [options]

Commands:
  serve [--no-migrate]   Start the server (API, webhooks, UI). Applies migrations first.
  migrate                Apply pending database migrations.
  review                 Perform a review run on one pull request. In GitHub Actions it
                         needs no flags: the pull request comes from the event payload.
    --repo owner/name    Repository of the pull request (local mode).
    --pr N               Pull request number (local mode, together with --repo).
    --dry-run            Print the result instead of publishing it.
  version                Print the version.
  help                   Show this help.

Review environment:
  CREX_VCS_TOKEN         GitHub token (required in local mode; overrides GITHUB_TOKEN).
  GITHUB_TOKEN           GitHub token in GitHub Actions.
  CREX_AI_PROVIDER       openai | anthropic | google | azure | openai-compatible | ollama
  CREX_AI_MODEL          Model id (deployment name for azure).
  CREX_AI_API_KEY        API key (provider default variables are not read; optional for
                         openai-compatible and ollama).
  CREX_AI_BASE_URL       Custom API address (required for azure and openai-compatible).
  CREX_AI_STRUCTURED_OUTPUT  json-schema (default) | prompt, for servers without JSON Schema.
  CREX_AI_CONTEXT_WINDOW The model's context window in tokens (default: the built-in model
                         catalog, 32768 for other models).`;

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

const COMMON = {
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
} satisfies ParseArgsOptionsConfig;

const COMMAND_OPTIONS = {
  serve: { 'no-migrate': { type: 'boolean', default: false } },
  migrate: {},
  review: {
    repo: { type: 'string' },
    pr: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
  version: {},
  help: {},
} satisfies Record<Command['name'], ParseArgsOptionsConfig>;

export function parseCommand(argv: string[]): Command {
  const first = argv[0];
  const name = first !== undefined && !first.startsWith('-') ? first : 'help';
  if (!Object.hasOwn(COMMAND_OPTIONS, name)) throw new UsageError(`Unknown command: ${name}`);
  const commandName = name as Command['name'];
  const args = first === name ? argv.slice(1) : argv;

  const { positionals, values } = parse(args, { ...COMMON, ...COMMAND_OPTIONS[commandName] });
  if (values.help) return { name: 'help' };
  if (values.version) return { name: 'version' };
  if (positionals.length > 0)
    throw new UsageError(`Unexpected arguments: ${positionals.join(' ')}`);

  switch (commandName) {
    case 'serve':
      return { name: 'serve', migrate: !values['no-migrate'] };
    case 'review':
      return parseReview(values);
    default:
      return { name: commandName };
  }
}

function parse(args: string[], options: ParseArgsOptionsConfig) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function parseReview(values: Record<string, unknown>): Command {
  const repo = values.repo;
  const pr = values.pr;
  const dryRun = values['dry-run'] === true;
  if (repo === undefined && pr === undefined) return { name: 'review', dryRun };
  if (typeof repo !== 'string') throw new UsageError('--pr needs --repo owner/name.');
  if (typeof pr !== 'string') throw new UsageError('--repo needs --pr N.');

  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(repo);
  if (!match) throw new UsageError(`--repo must look like owner/name, got "${repo}".`);
  if (!/^[1-9]\d*$/.test(pr))
    throw new UsageError(`--pr must be a pull request number, got "${pr}".`);

  return {
    name: 'review',
    target: { owner: match[1]!, name: match[2]!, pr: Number(pr) },
    dryRun,
  };
}
