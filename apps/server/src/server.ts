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
import { aiEnvOf, type ServerEnv } from './env';
import { consoleLog, type Log } from './log';
import { REVIEW_RUN_QUEUE, startQueue, type ReviewRunJob } from './queue';
import { recordDelivery } from './history';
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
  log?: Log;
}

export interface RunningServer {
  /** The HTTP app; `app.request` serves a request in-process. */
  app: Hono;
  /** Stops taking requests, lets running jobs finish, and disconnects. */
  close: () => Promise<void>;
}

/** The server cannot start; the message says why and what to check. */
export class StartupError extends Error {
  override readonly name = 'StartupError';
}

/**
 * Starts CRex in server mode: the HTTP app with the webhook endpoint, and the worker that
 * performs queued review runs, in one process.
 */
export async function startServer(env: ServerEnv, options: ServerOptions): Promise<RunningServer> {
  const log = options.log ?? consoleLog;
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

  const db = createDb(env.DATABASE_URL);
  const boss = await startQueue(env.DATABASE_URL, log);
  await boss.work<ReviewRunJob>(REVIEW_RUN_QUEUE, async ([job]) => {
    if (job)
      await performQueuedReviewRun({ db, github, botLogin, model, log }, job.data.reviewRunId);
  });

  const app = createApp({
    version: options.version,
    checkReady: () => pingDb(db),
    webDir: env.CREX_WEB_DIR,
    webhooks: createWebhookRoutes({
      githubSecret: env.CREX_GITHUB_WEBHOOK_SECRET,
      queueReviewRun: (event) => queueReviewRun({ db, boss, log }, event),
      recordDelivery: (delivery) => recordDelivery(db, delivery),
      log,
    }),
  });

  let server: ServerType | undefined;
  if (options.listen ?? true) {
    server = serve({ fetch: app.fetch, hostname: env.CREX_HOST, port: env.CREX_PORT }, (info) => {
      log(
        `CRex ${options.version} listening on http://${info.address}:${info.port} as ${botLogin}`,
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
      await boss.stop({ graceful: true });
      await db.$disconnect();
    },
  };
}
