import { createCrexYamlSource } from '@crex/config';
import { createApiContextProvider } from '@crex/context';
import {
  composePublication,
  performReviewRun,
  type CompletedReviewRun,
  type PrRef,
  type ReviewModel,
  type StatusCheckResult,
  type VcsProvider,
} from '@crex/core';
import type { Prisma, PrismaClient } from '@crex/db';
import type { GitHubApp, PullRequestEvent } from '@crex/vcs';
import type { PgBoss } from 'pg-boss';
import { GITHUB_CONNECTION, installationOf, repoRefOf } from './github-connection';
import { findingRows, llmCallRows } from './history';
import { message, type Log } from './log';
import { REVIEW_RUN_QUEUE, reviewRunKey, type ReviewRunJob } from './queue';
import { endUnfinishedReviewRun, failedCheck } from './review-run-status';

/**
 * What became of a pull request event: a new review run in `queued`, or nothing because a
 * review run for the same pull request, head commit and trigger is already queued or running.
 * #14 stores it as the outcome of the webhook delivery.
 */
export type QueueReviewRunResult =
  { outcome: 'queued'; reviewRunId: string } | { outcome: 'already_queued' };

/**
 * Records the repository (on first sight) and the pull request of a webhook, then creates a
 * review run in `queued` and queues the job that performs it in one transaction: the row exists
 * before any worker can see the job, and a taken key or a failure leaves neither.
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
  const singletonKey = reviewRunKey({
    repositoryId: repository.id,
    number: event.pr.number,
    headSha: event.headSha,
    trigger: event.trigger,
  });
  const what = `${event.repository.fullName}#${event.pr.number} (${event.trigger}, ${event.headSha})`;

  let reviewRunId: string;
  try {
    reviewRunId = await db.$transaction(async (tx) => {
      const run = await tx.reviewRun.create({
        data: {
          pullRequestId: pullRequest.id,
          trigger: event.trigger,
          baseSha: event.baseSha,
          headSha: event.headSha,
        },
      });
      const job: ReviewRunJob = { reviewRunId: run.id };
      // pg-boss inserts the job on the transaction's connection, so both commit or neither.
      const jobId = await boss.send(REVIEW_RUN_QUEUE, job, { singletonKey, db: executorOf(tx) });
      if (jobId === null) throw new KeyTaken();
      await tx.reviewRun.update({ where: { id: run.id }, data: { jobId } });
      return run.id;
    });
  } catch (error) {
    if (!(error instanceof KeyTaken)) throw error;
    log(`A review run for ${what} is already queued or running.`);
    return { outcome: 'already_queued' };
  }
  log(`Queued review run ${reviewRunId} for ${what}.`);
  return { outcome: 'queued', reviewRunId };
}

/** Rolls back the transaction of a pull request event whose key is taken. */
class KeyTaken extends Error {}

/** Lets pg-boss run its SQL inside a Prisma interactive transaction. */
function executorOf(tx: Prisma.TransactionClient) {
  return {
    executeSql: async (text: string, values: unknown[] = []) => ({
      rows: await tx.$queryRawUnsafe<unknown[]>(text, ...values),
    }),
  };
}

export interface ReviewRunWorkerDeps {
  db: PrismaClient;
  /** The GitHub App; its installations publish as `<slug>[bot]` (D62). */
  github: GitHubApp;
  model: ReviewModel;
  log: Log;
}

/**
 * Performs one queued review run: starts its status check, reads the pull request through an
 * installation-authenticated adapter, asks the model, publishes as in M1 and records how it
 * ended, on the status check too (D49). Errors end the review run as `failed` and the status
 * check as `failure`, and are not rethrown, so pg-boss never reruns a review run that may have
 * published half of its publication.
 *
 * `signal` is the job's: pg-boss aborts it when it fails the job (a lost heartbeat, the expiry
 * or a shutdown that ran out of time). From then on cleanup owns the review run, so the worker
 * stops, publishes nothing and leaves the review run and its status check to cleanup.
 */
export async function performQueuedReviewRun(
  deps: ReviewRunWorkerDeps,
  reviewRunId: string,
  signal?: AbortSignal,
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
  const pr: PrRef = { repo: repoRefOf(repository), number };
  let vcs: VcsProvider | undefined;

  /**
   * Ends the review run unless cleanup ended it first: completes the status check, then
   * stores the final status and `rows`. Failing to complete the status check does not change
   * the review run.
   */
  const end = (
    result: StatusCheckResult,
    data: Prisma.ReviewRunUpdateInput,
    rows: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => {},
  ) =>
    endUnfinishedReviewRun(db, run.id, async (tx, { statusCheckId }) => {
      if (vcs && statusCheckId !== null) {
        try {
          await vcs.completeStatusCheck(pr.repo, statusCheckId, result);
        } catch (error) {
          log(`Review run ${run.id}: could not complete the status check: ${message(error)}`);
        }
      }
      await tx.reviewRun.update({
        where: { id: run.id },
        data: { ...data, finishedAt: new Date() },
      });
      await rows(tx);
    });

  /** Throws `Stopped` once the job is lost or cleanup has ended the review run. */
  const ensureStillRunning = async () => {
    const current = await db.reviewRun.findUniqueOrThrow({
      where: { id: run.id },
      select: { status: true },
    });
    if (signal?.aborted || current.status !== 'running') throw new Stopped();
  };

  try {
    vcs = installationOf(deps.github, repository);
    const statusCheckId = await vcs.startStatusCheck(pr.repo, run.headSha);
    await db.reviewRun.update({ where: { id: run.id }, data: { statusCheckId } });
    const warn = (line: string) => log(`Review run ${run.id}: ${line}`);
    const outcome = await performReviewRun(
      {
        vcs,
        config: createCrexYamlSource(vcs, { warn }),
        context: createApiContextProvider(vcs),
        model: deps.model,
      },
      { pr, ...(signal ? { signal } : {}) },
    );
    await ensureStillRunning();
    if (outcome.status === 'skipped') {
      const skipped = await end(
        { conclusion: 'skipped', title: 'Review run skipped', text: outcome.reason },
        { status: 'skipped', skipReason: outcome.reason },
      );
      if (skipped) log(`Review run ${run.id} skipped: ${outcome.reason}.`);
      return;
    }
    await vcs.publish(pr, composePublication(outcome));
    const completed = await end(
      { conclusion: 'success', title: publishedTitle(outcome), text: outcome.summary },
      {
        status: 'completed',
        modelName: outcome.model,
        inputTokens: outcome.usage.inputTokens,
        outputTokens: outcome.usage.outputTokens,
      },
      async (tx) => {
        await tx.finding.createMany({ data: findingRows(run.id, outcome) });
        await tx.llmCall.createMany({ data: llmCallRows(run.id, outcome) });
      },
    );
    if (completed) log(`Review run ${run.id} completed on ${repository.fullName}#${number}.`);
    else log(`Review run ${run.id} was published after cleanup had ended it as failed.`);
  } catch (error) {
    if (error instanceof Stopped || signal?.aborted) {
      log(`Review run ${run.id} lost its job before publishing; nothing published.`);
      return;
    }
    const failed = await end(failedCheck(message(error)), {
      status: 'failed',
      error: message(error),
    });
    if (failed) log(`Review run ${run.id} failed: ${message(error)}`);
  }
}

/** The review run lost its job, or cleanup ended it, while the worker was still on it. */
class Stopped extends Error {}

/** E.g. `2 inline comments, 1 finding in the summary comment`. */
function publishedTitle(outcome: CompletedReviewRun): string {
  const { inline, outsideHunks } = outcome.placement;
  return `${count(inline.length, 'inline comment')}, ${count(outsideHunks.length, 'finding')} in the summary comment`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
