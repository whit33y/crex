import type { AiLanguageModel } from '@crex/ai';
import pkg from '../package.json' with { type: 'json' };
import { parseCommand, USAGE, UsageError } from './args';
import { review } from './review';

/** Environment variables as the process sees them. */
export type Env = Record<string, string | undefined>;

export interface TextOutput {
  write(chunk: string): unknown;
}

/** Everything `crex` takes from the outside world; tests pass fakes. */
export interface CliIo {
  env: Env;
  stdout: TextOutput;
  stderr: TextOutput;
  /** Language model to use instead of building one from CREX_AI_* (tests pass a mock). */
  model?: AiLanguageModel;
  /** Throttling and retries of GitHub requests; tests turn them off. Default: on. */
  githubThrottleAndRetry?: boolean;
}

/** Exit codes: 0 done or skipped, 1 error, 2 wrong usage (D37). */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  try {
    const command = parseCommand(argv);
    switch (command.name) {
      case 'help':
        io.stdout.write(`${USAGE}\n`);
        return 0;
      case 'version':
        io.stdout.write(`${pkg.version}\n`);
        return 0;
      case 'review':
        return await review(command, io);
      case 'migrate':
        return await (await import('./serve')).migrate(io);
      case 'serve':
        return await (await import('./serve')).serve(command.migrate, io);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr.write(`${error.message}\n\n${USAGE}\n`);
      return 2;
    }
    io.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return 1;
  }
}
