import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_ENV_VARIABLES } from './env';

/** `.env.example` documents every variable the server reads, so an admin can fill `.env` from it alone. */

const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');

/** `NAME=value` lines, and `# NAME=value` for optional variables left commented out. */
const listed = new Set(
  example
    .split('\n')
    .map((line) => /^(?:#\s*)?([A-Z][A-Z0-9_]*)=/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined),
);

describe('.env.example', () => {
  it('lists every variable the server environment parser accepts', () => {
    const missing = SERVER_ENV_VARIABLES.filter((name) => !listed.has(name));
    expect(missing).toEqual([]);
  });
});
