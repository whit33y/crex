import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EnvError, parseServerEnv } from './env';

/** Seam 3: the server environment parser called as a function. */

const validKey = Buffer.alloc(32, 7).toString('base64');
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs1', format: 'pem' })
  .toString();

const base = {
  DATABASE_URL: 'postgresql://crex:crex@localhost:5432/crex',
  CREX_MASTER_KEY: validKey,
  CREX_GITHUB_APP_ID: '123456',
  CREX_GITHUB_APP_PRIVATE_KEY: PEM,
  CREX_GITHUB_WEBHOOK_SECRET: 'webhook-secret',
  CREX_AI_PROVIDER: 'anthropic',
  CREX_AI_MODEL: 'claude-sonnet-4-5',
  CREX_AI_API_KEY: 'sk-test',
};

function problemsOf(source: Record<string, string | undefined>): string {
  try {
    parseServerEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error.message;
    throw error;
  }
  throw new Error('parseServerEnv accepted the environment');
}

describe('parseServerEnv', () => {
  it('applies defaults', () => {
    expect(parseServerEnv(base)).toMatchObject({ CREX_HOST: '0.0.0.0', CREX_PORT: 3000 });
  });

  it('refuses to start without a master key', () => {
    expect(() => parseServerEnv({ ...base, CREX_MASTER_KEY: undefined })).toThrow(/openssl rand/);
  });

  it.each([
    ['too short', Buffer.alloc(16).toString('base64')],
    ['not base64', 'not-a-key!'.repeat(5)],
  ])('rejects a master key that is %s', (_, key) => {
    expect(() => parseServerEnv({ ...base, CREX_MASTER_KEY: key })).toThrow(EnvError);
  });

  it('rejects a non-PostgreSQL database URL', () => {
    expect(() => parseServerEnv({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/PostgreSQL/);
  });
});

describe('parseServerEnv: the GitHub App', () => {
  it('reads the App ID, private key, webhook secret and API URL', () => {
    const env = parseServerEnv({
      ...base,
      CREX_GITHUB_API_URL: 'https://github.example.com/api/v3',
    });
    expect(env).toMatchObject({
      CREX_GITHUB_APP_ID: '123456',
      CREX_GITHUB_APP_PRIVATE_KEY: PEM.trim(),
      CREX_GITHUB_WEBHOOK_SECRET: 'webhook-secret',
      CREX_GITHUB_API_URL: 'https://github.example.com/api/v3',
    });
  });

  it('leaves the API URL unset for github.com', () => {
    expect(parseServerEnv(base).CREX_GITHUB_API_URL).toBeUndefined();
  });

  it('accepts a private key on one line with escaped line breaks', () => {
    const oneLine = PEM.trim().replaceAll('\n', '\\n');
    expect(oneLine).not.toContain('\n');
    const env = parseServerEnv({ ...base, CREX_GITHUB_APP_PRIVATE_KEY: oneLine });
    expect(env.CREX_GITHUB_APP_PRIVATE_KEY).toBe(PEM.trim());
  });

  it.each([
    ['CREX_GITHUB_APP_ID', /CREX_GITHUB_APP_ID is required/],
    ['CREX_GITHUB_APP_PRIVATE_KEY', /CREX_GITHUB_APP_PRIVATE_KEY is required/],
    ['CREX_GITHUB_WEBHOOK_SECRET', /CREX_GITHUB_WEBHOOK_SECRET is required/],
  ])('names a missing %s', (name, message) => {
    expect(problemsOf({ ...base, [name]: undefined })).toMatch(message);
    expect(problemsOf({ ...base, [name]: '' })).toMatch(message);
  });

  it.each([
    ['CREX_GITHUB_APP_ID', 'my-app', /CREX_GITHUB_APP_ID must be the numeric App ID/],
    ['CREX_GITHUB_APP_PRIVATE_KEY', 'not a key', /CREX_GITHUB_APP_PRIVATE_KEY must be .* PEM/],
    [
      'CREX_GITHUB_APP_PRIVATE_KEY',
      '-----BEGIN RSA PRIVATE KEY-----\\nAAAA\\n-----END RSA PRIVATE KEY-----',
      /CREX_GITHUB_APP_PRIVATE_KEY must be .* PEM/,
    ],
    ['CREX_GITHUB_API_URL', 'github.example.com', /CREX_GITHUB_API_URL must be an http\(s\) URL/],
  ])('names a malformed %s', (name, value, message) => {
    expect(problemsOf({ ...base, [name]: value })).toMatch(message);
  });

  it('never repeats the private key in an error message', () => {
    const broken = PEM.replace('MII', 'XXX');
    expect(problemsOf({ ...base, CREX_GITHUB_APP_PRIVATE_KEY: broken })).not.toContain(
      broken.slice(40, 80),
    );
  });

  it('lists every problem at once', () => {
    const message = problemsOf({
      ...base,
      CREX_GITHUB_APP_ID: undefined,
      CREX_GITHUB_WEBHOOK_SECRET: undefined,
      CREX_AI_PROVIDER: undefined,
    });
    expect(message).toMatch(/CREX_GITHUB_APP_ID/);
    expect(message).toMatch(/CREX_GITHUB_WEBHOOK_SECRET/);
    expect(message).toMatch(/CREX_AI_PROVIDER/);
  });
});

describe('parseServerEnv: the model', () => {
  it('reads the CREX_AI_* variables of CI mode', () => {
    expect(parseServerEnv(base)).toMatchObject({
      CREX_AI_PROVIDER: 'anthropic',
      CREX_AI_MODEL: 'claude-sonnet-4-5',
    });
  });

  it.each([
    [{ CREX_AI_PROVIDER: undefined }, /CREX_AI_PROVIDER is required/],
    [{ CREX_AI_PROVIDER: 'skynet' }, /Unknown CREX_AI_PROVIDER "skynet"/],
    [{ CREX_AI_MODEL: undefined }, /CREX_AI_MODEL is required/],
    [{ CREX_AI_API_KEY: undefined }, /CREX_AI_API_KEY is required for provider anthropic/],
    [{ CREX_AI_STRUCTURED_OUTPUT: 'xml' }, /CREX_AI_STRUCTURED_OUTPUT/],
    [{ CREX_AI_CONTEXT_WINDOW: 'lots' }, /CREX_AI_CONTEXT_WINDOW/],
  ])('names a missing or malformed variable: %o', (change, message) => {
    expect(problemsOf({ ...base, ...change })).toMatch(message);
  });
});
