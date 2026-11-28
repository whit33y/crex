import { describe, expect, it } from 'vitest';
import { EnvError, parseServerEnv } from './env';

const validKey = Buffer.alloc(32, 7).toString('base64');
const base = {
  DATABASE_URL: 'postgresql://crex:crex@localhost:5432/crex',
  CREX_MASTER_KEY: validKey,
};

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
