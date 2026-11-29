import { createCrexYamlSource } from '@crex/config';
import { createApiContextProvider } from '@crex/context';
import { composePublication, performReviewRun, type PrRef, type ReviewModel } from '@crex/core';
import type { PrismaClient } from '@crex/db';
import type { GitHubApp, PullRequestEvent } from '@crex/vcs';
import type { PgBoss } from 'pg-boss';
import type { Log } from './log';
import { REVIEW_RUN_QUEUE, reviewRunKey, type ReviewRunJob } from './queue';

/** The one VCS connection of M2, defined by the environment (D58). */
export const GITHUB_CONNECTION = 'github';

/**
 * What became of a pull request event: a new review run in `queued`, or nothing because a
 * review run for the same pull request, head commit and trigger is already queued or running.
 * #14 stores it as the outcome of the webhook delivery.
 */
export type QueueReviewRunResult =
  { outcome: 'queued'; reviewRunId: string } | { outcome: 'already_queued' };

/**
 * Records the repository (on first sight) and the pull request of a webhook, creates a review
 * run in `queued` and queues the job that performs it. The row exists before the job, so a
 * worker always finds it; when the key is taken the row is removed again and no job exists.
 */
export async function queueReviewRun(
  deps: { db: PrismaClient; boss: PgBoss; log: Log },
  event: PullRequestEvent,
): Promise<QueueReviewRunResult> {
  const { db, boss, log } = deps;
  const installationId = BigInt(event.installationId);
  const repository = await db.repository.upsert({
    where: {
      connectionId_externalId: {
        connectionId: GITHUB_CONNECTION,
        externalId: event.repository.externalId,
      },
    },
    create: {
      connectionId: GITHUB_CONNECTION,
      externalId: event.repository.externalId,
      fullName: event.repository.fullName,
      installationId,
    },
    update: { fullName: event.repository.fullName, installationId },
  });
  const pullRequest = await db.pullRequest.upsert({
    where: { repositoryId_number: { repositoryId: repository.id, number: event.pr.number } },
    create: { repositoryId: repository.id, number: event.pr.number },
    update: {},
  });
  const run = await db.reviewRun.create({
    data: {
      pullRequestId: pullRequest.id,
      trigger: event.trigger,
      baseSha: event.baseSha,
      headSha: event.headSha,
    },
  });
  const job: ReviewRunJob = { reviewRunId: run.id };
  const singletonKey = reviewRunKey({
    repositoryId: repository.id,
    number: event.pr.number,
    headSha: event.headSha,
    trigger: event.trigger,
  });
  const what = `${event.repository.fullName}#${event.pr.number} (${event.trigger}, ${event.headSha})`;
  let jobId: string | null;
  try {
    jobId = await boss.send(REVIEW_RUN_QUEUE, job, { singletonKey });
  } catch (error) {
    await db.reviewRun.update({
      where: { id: run.id },
      data: { status: 'failed', error: `Could not queue the review run: ${message(error)}` },
    });
    throw error;
  }
  if (jobId === null) {
    await db.reviewRun.delete({ where: { id: run.id } });
    log(`A review run for ${what} is already queued or running.`);
    return { outcome: 'already_queued' };
  }
  await db.reviewRun.update({ where: { id: run.id }, data: { jobId } });
  log(`Queued review run ${run.id} for ${what}.`);
  return { outcome: 'queued', reviewRunId: run.id };
}

export interface ReviewRunWorkerDeps {
  db: PrismaClient;
  github: GitHubApp;
  /** `<slug>[bot]`: the adapter finds its summary comment by this author (D62). */
  botLogin: string;
  model: ReviewModel;
  log: Log;
}

/**
 * Performs one queued review run: reads the pull request through an installation-authenticated
 * adapter, asks the model, publishes as in M1 and records how it ended. Errors end the review
 * run as `failed` and are not rethrown, so pg-boss never reruns a review run that may have
 * published half of its publication.
 */
export async function performQueuedReviewRun(
  deps: ReviewRunWorkerDeps,
  reviewRunId: string,
): Promise<void> {
  const { db, log } = deps;
  const claimed = await db.reviewRun.updateMany({
    where: { id: reviewRunId, status: 'queued' },
    data: { status: 'running', startedAt: new Date() },
  });
  if (claimed.count === 0) return;

  const run = await db.reviewRun.findUniqueOrThrow({
    where: { id: reviewRunId },
    include: { pullRequest: { include: { repository: true } } },
  });
  const { repository, number } = run.pullRequest;
  const finish = (data: Parameters<PrismaClient['reviewRun']['update']>[0]['data']) =>
    db.reviewRun.update({ where: { id: run.id }, data: { ...data, finishedAt: new Date() } });

  try {
    const [owner = '', name = ''] = repository.fullName.split('/');
    const pr: PrRef = { repo: { owner, name }, number };
    if (repository.installationId === null) {
      throw new Error(`No GitHub App installation is known for ${repository.fullName}.`);
    }
    const warn = (line: string) => log(`Review run ${run.id}: ${line}`);
    const vcs = deps.github.installation(Number(repository.installationId), {
      login: deps.botLogin,
    });
    const outcome = await performReviewRun(
      {
        vcs,
        config: createCrexYamlSource(vcs, { warn }),
        context: createApiContextProvider(vcs),
        model: deps.model,
      },
      { pr },
    );
    if (outcome.status === 'skipped') {
      await finish({ status: 'skipped', skipReason: outcome.reason });
      log(`Review run ${run.id} skipped: ${outcome.reason}.`);
      return;
    }
    await vcs.publish(pr, composePublication(outcome));
    await finish({
      status: 'completed',
      modelName: outcome.model,
      inputTokens: outcome.usage.inputTokens,
      outputTokens: outcome.usage.outputTokens,
    });
    log(`Review run ${run.id} completed on ${repository.fullName}#${number}.`);
  } catch (error) {
    await finish({ status: 'failed', error: message(error) });
    log(`Review run ${run.id} failed: ${message(error)}`);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
