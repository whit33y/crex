import { generateKeyPairSync } from 'node:crypto';
import type { AiLanguageModel } from '@crex/ai';
import { createDb, type PrismaClient } from '@crex/db';
import {
  pullRequestPayload,
  useFakeGitHub,
  useTestDatabase,
  webhookDelivery,
  type FakePullRequest,
  type FullFakePullRequest,
  type WebhookDeliveryOptions,
} from '@crex/testing';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { parseServerEnv } from '../env';
import { startServer, type RunningServer } from '../server';

/**
 * Seam 1 harness: the whole server in the test process, as `crex serve` runs it with role
 * `all`, against a PostgreSQL database of the test file's own, the fake GitHub on msw and a
 * mock language model. Tests talk to it only from the outside: webhook deliveries in, then
 * what reached the fake GitHub and what the database says.
 */

export const WEBHOOK_SECRET = 'test-webhook-secret';
export const APP_ID = 4242;
export const APP_SLUG = 'crex-test';
export const BOT_LOGIN = `${APP_SLUG}[bot]`;
export const INSTALLATION_ID = 777;

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const APP_PRIVATE_KEY = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const APP_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** A server environment that passes validation. Tests override single variables. */
export function serverEnv(databaseUrl: string): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl,
    CREX_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
    CREX_GITHUB_APP_ID: String(APP_ID),
    CREX_GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY,
    CREX_GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    // The model comes from the test; these only have to be valid.
    CREX_AI_PROVIDER: 'openai-compatible',
    CREX_AI_MODEL: 'mock-model',
    CREX_AI_BASE_URL: 'http://ai.invalid/v1',
  };
}

export interface StartOptions {
  model: AiLanguageModel;
  /** Environment variables to add or override; `undefined` removes one. */
  env?: Record<string, string | undefined>;
  /** How often the worker looks for review runs whose job pg-boss has failed. */
  cleanupIntervalMs?: number;
  /** How long `close()` lets running jobs finish. */
  shutdownTimeoutMs?: number;
}

const FINAL_STATUSES = ['completed', 'skipped', 'failed'];

export function useServer() {
  const github = useFakeGitHub();
  const databaseUrl = useTestDatabase();
  const logs: string[] = [];
  let db: PrismaClient | undefined;
  // Servers started in the current test; a test may start an `api` and a `worker` side by side.
  const servers: RunningServer[] = [];

  const database = () => {
    if (!db) throw new Error('The database is open only inside tests and hooks.');
    return db;
  };

  /** Waits until no review run is `queued` or `running`, and returns all of them. */
  const settled = async (timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const runs = await database().reviewRun.findMany({ orderBy: { createdAt: 'asc' } });
      if (runs.every((run) => FINAL_STATUSES.includes(run.status))) return runs;
      if (Date.now() > deadline) {
        throw new Error(`Review runs did not settle: ${runs.map((run) => run.status).join(', ')}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  beforeAll(() => {
    db = createDb(databaseUrl());
  });

  afterEach(async () => {
    if (servers.length > 0) {
      await settled();
      for (const running of servers.splice(0)) await running.close();
    }
    logs.length = 0;
    await database().$executeRawUnsafe(
      'TRUNCATE TABLE review_runs, pull_requests, repositories CASCADE',
    );
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  return {
    github,
    db: database,
    /** The connection string of the test file's database (for a test-side pg-boss). */
    databaseUrl: () => databaseUrl(),
    /** Runs `fn` with a pg-boss of the test's own on the server's database. */
    async withBoss<T>(fn: (boss: PgBoss) => Promise<T>): Promise<T> {
      const boss = new PgBoss({ connectionString: databaseUrl(), supervise: false });
      await boss.start();
      try {
        return await fn(boss);
      } finally {
        await boss.stop({ graceful: false });
      }
    },

    /** Lines the server logged during the current test. */
    logs,
    settled,

    /**
     * Registers the GitHub App on the fake GitHub and starts a server. Called again in the same
     * test, it starts another server on the same database (for separate roles).
     */
    async start({ model, env = {}, ...timings }: StartOptions): Promise<RunningServer> {
      github.registerApp({
        id: APP_ID,
        slug: APP_SLUG,
        publicKey: APP_PUBLIC_KEY,
        installations: [INSTALLATION_ID],
      });
      const source: Record<string, string | undefined> = { ...serverEnv(databaseUrl()), ...env };
      const server = await startServer(parseServerEnv(source), {
        version: 'test',
        listen: false,
        model,
        githubThrottleAndRetry: false,
        ...timings,
        log: (line) => logs.push(line),
      });
      servers.push(server);
      return server;
    },

    /** Puts a pull request on the fake GitHub and returns it with every field filled in. */
    addPullRequest: (pr: FakePullRequest): FullFakePullRequest => github.addPullRequest(pr),

    /** Sends a webhook delivery to `POST /webhooks/github`, signed with the test secret. */
    async deliver(event: string, payload: unknown, options: WebhookDeliveryOptions = {}) {
      // The first server started in the test takes the webhooks.
      const server = servers[0];
      if (!server) throw new Error('Start the server first.');
      const { headers, body } = webhookDelivery(event, payload, {
        secret: WEBHOOK_SECRET,
        ...options,
      });
      return server.app.request('/webhooks/github', { method: 'POST', headers, body });
    },

    /** Sends the `pull_request` delivery GitHub sends for `action` on a fake pull request. */
    async deliverPullRequest(
      action: string,
      pr: FullFakePullRequest,
      options: WebhookDeliveryOptions = {},
    ) {
      return this.deliver(
        'pull_request',
        pullRequestPayload(action, pr, { installationId: INSTALLATION_ID }),
        options,
      );
    },
  };
}
