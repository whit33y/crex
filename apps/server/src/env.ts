import { z } from 'zod';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** CREX_MASTER_KEY encrypts stored secrets (spec 11): 32 random bytes, base64-encoded. */
const masterKey = z
  .string({ error: 'CREX_MASTER_KEY is required. Generate one with: openssl rand -base64 32' })
  .refine((value) => BASE64.test(value) && Buffer.from(value, 'base64').length === 32, {
    error: 'CREX_MASTER_KEY must be 32 bytes encoded as base64 (openssl rand -base64 32).',
  });

const serverEnvSchema = z.object({
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required.' }).startsWith('postgres', {
    error: 'DATABASE_URL must be a PostgreSQL connection string.',
  }),
  CREX_MASTER_KEY: masterKey,
  CREX_HOST: z.string().default('0.0.0.0'),
  CREX_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Directory with the built Angular app. When unset, the server serves only the API. */
  CREX_WEB_DIR: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvError extends Error {
  override readonly name = 'EnvError';
}

export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.message}`).join('\n');
    throw new EnvError(`Invalid configuration:\n${problems}`);
  }
  return result.data;
}
