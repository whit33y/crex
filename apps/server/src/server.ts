import { serve, type ServerType } from '@hono/node-server';
import {
  contextWindowFromEnv,
  createModelFromEnv,
  createReviewModel,
  structuredOutputModeFromEnv,
  type AiLanguageModel,
} from '@crex/ai';
import { createDb, pingDb } from '@crex/db';
import { createGitHubApp } from '@crex/vcs';
import type { Hono } from 'hono';
import { createApp } from './app';
import { aiEnvOf, type AllServerEnv, type ServerEnv, type WorkerServerEnv } from './env';
import { consoleLog, type Log } from './log';
import { REVIEW_RUN_QUEUE, startQueue, type ReviewRunJob } from './queue';
import { recordDelivery } from './history';
import { startCleanup } from './recovery';
import { performQueuedReviewRun, queueReviewRun } from './review-runs';
import { createWebhookRoutes } from './webhooks';

export interface ServerOptions {
  version: string;
  /** Listen on CREX_HOST:CREX_PORT. On by default; tests call `app.request` instead. */
  listen?: boolean;
  /** Language model to use instead of building one from CREX_AI_* (tests pass a mock). */
  model?: AiLanguageModel;
  /** GitHub request throttling and retries; on by default, tests turn it off. */
  githubThrottleAndRetry?: boolean;
  /** How often a worker looks for review runs whose job pg-boss has failed; a minute by default. */
  cleanupIntervalMs?: number;
  /** How long `close()` lets running jobs finish; pg-boss's 30 seconds by default (D68). */
  shutdownTimeoutMs?: number;
  log?: Log;
}

export interface RunningServer {
  /** The HTTP app; `app.request` serves a request in-process. */
  app: Hono;
  /** Stops taking requests, lets running jobs finish, and disconnects. */
  close: () => Promise<void>;
}

/** pg-boss's default: how long `close()` lets running jobs finish (D68). */
const SHUTDOWN_TIMEOUT_MS = 30_000;

/** The server cannot start; the message says why and what to check. */
export class StartupError extends Error {
  override readonly name = 'StartupError';
}

/**
 * Starts CRex in server mode, in the role CREX_ROLE names (D52): `api` serves HTTP and queues
 * jobs, `worker` performs queued review runs, `all` does both in one process. Every role answers
 * `/healthz` and `/readyz`.
 */
export async function startServer(env: ServerEnv, options: ServerOptions): Promise<RunningServer> {
  const log = options.log ?? consoleLog;
  // The worker's GitHub App and model are checked before anything else starts.
  const worker = env.CREX_ROLE === 'api' ? undefined : await prepareWorker(env, options);

  const db = createDb(env.DATABASE_URL);
  const boss = await startQueue(env.DATABASE_URL, log);
  let stopCleanup: (() => Promise<void>) | undefined;
  if (worker) {
    const deps = { db, log, ...worker };
    await boss.work<ReviewRunJob>(
      REVIEW_RUN_QUEUE,
      { localConcurrency: env.CREX_WORKER_CONCURRENCY },
      async ([job]) => {
        if (job) await performQueuedReviewRun(deps, job.data.reviewRunId);
      },
    );
    // Review runs left behind by a dead worker or an earlier shutdown end now (D64, D68).
    stopCleanup = await startCleanup({ ...deps, boss }, options.cleanupIntervalMs);
  }

  const app = createApp({
    version: options.version,
    checkReady: () => pingDb(db),
    webDir: env.CREX_WEB_DIR,
    webhooks:
      env.CREX_ROLE === 'worker'
        ? undefined
        : createWebhookRoutes({
            githubSecret: env.CREX_GITHUB_WEBHOOK_SECRET,
            queueReviewRun: (event) => queueReviewRun({ db, boss, log }, event),
            recordDelivery: (delivery) => recordDelivery(db, delivery),
            log,
          }),
  });

  let server: ServerType | undefined;
  if (options.listen ?? true) {
    server = serve({ fetch: app.fetch, hostname: env.CREX_HOST, port: env.CREX_PORT }, (info) => {
      const as = worker ? ` as ${worker.botLogin}` : '';
      log(
        `CRex ${options.version} (${env.CREX_ROLE}) listening on http://${info.address}:${info.port}${as}`,
      );
    });
  }

  return {
    app,
    close: async () => {
      if (server) {
        const listening = server;
        await new Promise<void>((resolve, reject) =>
          listening.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await stopCleanup?.();
      // Jobs still running after the timeout are failed by pg-boss; the next cleanup ends
      // their review runs (D68).
      await boss.stop({
        graceful: true,
        timeout: options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS,
      });
      await db.$disconnect();
    },
  };
}

/** Authenticates as the GitHub App, learns its bot login and builds the model. */
async function prepareWorker(env: WorkerServerEnv | AllServerEnv, options: ServerOptions) {
  const github = createGitHubApp({
    appId: env.CREX_GITHUB_APP_ID,
    privateKey: env.CREX_GITHUB_APP_PRIVATE_KEY,
    baseUrl: env.CREX_GITHUB_API_URL,
    throttleAndRetry: options.githubThrottleAndRetry ?? true,
  });
  const botLogin = await github.botLogin().catch((error: unknown) => {
    throw new StartupError(
      `GitHub rejected the App credentials: ${error instanceof Error ? error.message : String(error)}. Check CREX_GITHUB_APP_ID and CREX_GITHUB_APP_PRIVATE_KEY.`,
    );
  });

  const ai = aiEnvOf(env);
  const languageModel = options.model ?? createModelFromEnv(ai).model;
  const model = createReviewModel(languageModel, {
    structuredOutput: structuredOutputModeFromEnv(ai),
    contextWindow: contextWindowFromEnv(ai, languageModel.modelId),
  });
  return { github, botLogin, model };
}
