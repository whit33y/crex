import { createPrivateKey } from 'node:crypto';
import {
  contextWindowFromEnv,
  createModelFromEnv,
  ModelConfigError,
  structuredOutputModeFromEnv,
} from '@crex/ai';
import { z } from 'zod';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** CREX_MASTER_KEY encrypts stored secrets (spec 11): 32 random bytes, base64-encoded. */
const masterKey = z
  .string({ error: 'CREX_MASTER_KEY is required. Generate one with: openssl rand -base64 32' })
  .refine((value) => BASE64.test(value) && Buffer.from(value, 'base64').length === 32, {
    error: 'CREX_MASTER_KEY must be 32 bytes encoded as base64 (openssl rand -base64 32).',
  });

/** The GitHub App the server acts as (D54): registered by hand, given in the environment. */
const appId = z
  .string({ error: 'CREX_GITHUB_APP_ID is required: the App ID from the GitHub App settings.' })
  .trim()
  .regex(/^[1-9]\d*$/, {
    error: 'CREX_GITHUB_APP_ID must be the numeric App ID from the GitHub App settings.',
  });

/** PEM, with escaped `\n` accepted so the key fits on one `.env` line. */
const privateKey = z
  .string({
    error: 'CREX_GITHUB_APP_PRIVATE_KEY is required: the private key generated for the GitHub App.',
  })
  .transform((value) => value.trim().replaceAll('\\n', '\n'))
  .refine(isPrivateKey, {
    error:
      'CREX_GITHUB_APP_PRIVATE_KEY must be the GitHub App private key in PEM (-----BEGIN RSA PRIVATE KEY----- ...). On one line, write the line breaks as \\n.',
  });

const webhookSecret = z
  .string({
    error: 'CREX_GITHUB_WEBHOOK_SECRET is required: the webhook secret set in the GitHub App.',
  })
  .min(1, { error: 'CREX_GITHUB_WEBHOOK_SECRET must not be empty.' });

const apiUrl = z
  .url({
    protocol: /^https?$/,
    error: 'CREX_GITHUB_API_URL must be an http(s) URL, such as https://github.example.com/api/v3.',
  })
  .optional();

const optionalText = z.string().optional();

export const SERVER_ROLES = ['api', 'worker', 'all'] as const;
export type ServerRole = (typeof SERVER_ROLES)[number];

/** What the process runs (D52): the HTTP API, the worker, or both. */
const role = z
  .enum(SERVER_ROLES, { error: 'CREX_ROLE must be api, worker or all.' })
  .default('all');

/** Variables every role reads. */
const commonShape = {
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required.' }).startsWith('postgres', {
    error: 'DATABASE_URL must be a PostgreSQL connection string.',
  }),
  CREX_MASTER_KEY: masterKey,
  CREX_HOST: z.string().default('0.0.0.0'),
  CREX_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Directory with the built Angular app. When unset, the server serves only the API. */
  CREX_WEB_DIR: optionalText,
  /** How many review runs one worker performs at once. */
  CREX_WORKER_CONCURRENCY: z
    .string()
    .regex(/^\d+$/, {
      error: 'CREX_WORKER_CONCURRENCY must be a whole number of at least 1.',
    })
    .transform(Number)
    .pipe(
      z.number().int().min(1, {
        error: 'CREX_WORKER_CONCURRENCY must be a whole number of at least 1.',
      }),
    )
    .default(2),
};

/** Variables the API role reads: it verifies webhooks and queues jobs, nothing more. */
const apiShape = {
  CREX_GITHUB_WEBHOOK_SECRET: webhookSecret,
};

/** Variables the worker role reads: it talks to GitHub as the App and to the model. */
const workerShape = {
  CREX_GITHUB_APP_ID: appId,
  CREX_GITHUB_APP_PRIVATE_KEY: privateKey,
  /** REST API root for GitHub Enterprise Server; api.github.com when unset. */
  CREX_GITHUB_API_URL: apiUrl,
  // The model, as in CI mode (D46). Checked as a whole by `aiProblems`.
  CREX_AI_PROVIDER: optionalText,
  CREX_AI_MODEL: optionalText,
  CREX_AI_API_KEY: optionalText,
  CREX_AI_BASE_URL: optionalText,
  CREX_AI_STRUCTURED_OUTPUT: optionalText,
  CREX_AI_CONTEXT_WINDOW: optionalText,
};

const roleSchemas = {
  api: z.object({ ...commonShape, ...apiShape, CREX_ROLE: z.literal('api') }),
  worker: z.object({ ...commonShape, ...workerShape, CREX_ROLE: z.literal('worker') }),
  all: z.object({ ...commonShape, ...apiShape, ...workerShape, CREX_ROLE: z.literal('all') }),
};

/** Every variable the server reads, in any role. `.env.example` must list each one. */
export const SERVER_ENV_VARIABLES: readonly string[] = Object.keys(roleSchemas.all.shape);

export type ApiServerEnv = z.infer<(typeof roleSchemas)['api']>;
export type WorkerServerEnv = z.infer<(typeof roleSchemas)['worker']>;
export type AllServerEnv = z.infer<(typeof roleSchemas)['all']>;
/** The validated environment; each role carries only the variables it reads. */
export type ServerEnv = ApiServerEnv | WorkerServerEnv | AllServerEnv;

export class EnvError extends Error {
  override readonly name = 'EnvError';
}

export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  // An empty value in a `.env` file means "not set".
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );
  const roleResult = role.safeParse(present.CREX_ROLE);
  // With an unknown role, check everything, so every other problem shows up at once too.
  const checked: ServerRole = roleResult.success ? roleResult.data : 'all';
  const result = roleSchemas[checked].safeParse({ ...present, CREX_ROLE: checked });
  const problems = [
    ...(roleResult.success ? [] : roleResult.error.issues.map((issue) => issue.message)),
    ...(result.success ? [] : result.error.issues.map((issue) => issue.message)),
    ...(checked === 'api' ? [] : aiProblems(present)),
  ];
  if (!result.success || problems.length > 0) {
    throw new EnvError(
      `Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
    );
  }
  return result.data;
}

/** The CREX_AI_* variables, as the AI package reads them. */
export function aiEnvOf(env: WorkerServerEnv | AllServerEnv): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith('CREX_AI_') && typeof entry[1] === 'string',
    ),
  );
}

function isPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}

/** Builds the model exactly as the worker will, to report a bad CREX_AI_* value at startup. */
function aiProblems(env: Record<string, string | undefined>): string[] {
  try {
    const { model } = createModelFromEnv(env);
    structuredOutputModeFromEnv(env);
    contextWindowFromEnv(env, model.modelId);
    return [];
  } catch (error) {
    if (error instanceof ModelConfigError) return [error.message];
    throw error;
  }
}
