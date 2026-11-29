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
import type { PrismaClient } from '@crex/db';
import type { GitHubApp, PullRequestEvent } from '@crex/vcs';
import type { PgBoss } from 'pg-boss';
import { findingRows, llmCallRows } from './history';
import type { Log } from './log';
import { REVIEW_RUN_QUEUE, type ReviewRunJob } from './queue';

/** The one VCS connection of M2, defined by the environment (D58). */
export const GITHUB_CONNECTION = 'github';

/**
 * Records the repository (on first sight) and the pull request of a webhook, creates a review
 * run in `queued` and queues the job that performs it.
 */
export async function queueReviewRun(
  deps: { db: PrismaClient; boss: PgBoss; log: Log },
  event: PullRequestEvent,
): Promise<string> {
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
  try {
    const jobId = await boss.send(REVIEW_RUN_QUEUE, job);
    await db.reviewRun.update({ where: { id: run.id }, data: { jobId } });
  } catch (error) {
    await db.reviewRun.update({
      where: { id: run.id },
      data: { status: 'failed', error: `Could not queue the review run: ${message(error)}` },
    });
    throw error;
  }
  log(
    `Queued review run ${run.id} for ${event.repository.fullName}#${event.pr.number} (${event.trigger}).`,
  );
  return run.id;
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
 * Performs one queued review run: starts its status check, reads the pull request through an
 * installation-authenticated adapter, asks the model, publishes as in M1 and records how it
 * ended, on the status check too (D49). Errors end the review run as `failed` and the status
 * check as `failure`, and are not rethrown, so pg-boss never reruns a review run that may have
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

  const [owner = '', name = ''] = repository.fullName.split('/');
  const pr: PrRef = { repo: { owner, name }, number };
  let vcs: VcsProvider | undefined;
  let statusCheckId: string | undefined;
  /**
   * Completes the status check before the final status is stored, so a finished review run
   * has a finished status check. Failing to complete it does not change the review run.
   */
  const completeStatusCheck = async (result: StatusCheckResult) => {
    if (!vcs || statusCheckId === undefined) return;
    try {
      await vcs.completeStatusCheck(pr.repo, statusCheckId, result);
    } catch (error) {
      log(`Review run ${run.id}: could not complete the status check: ${message(error)}`);
    }
  };

  try {
    if (repository.installationId === null) {
      throw new Error(`No GitHub App installation is known for ${repository.fullName}.`);
    }
    const warn = (line: string) => log(`Review run ${run.id}: ${line}`);
    vcs = deps.github.installation(Number(repository.installationId), {
      login: deps.botLogin,
    });
    statusCheckId = await vcs.startStatusCheck(pr.repo, run.headSha);
    await db.reviewRun.update({ where: { id: run.id }, data: { statusCheckId } });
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
      await completeStatusCheck({
        conclusion: 'skipped',
        title: 'Review run skipped',
        text: outcome.reason,
      });
      await finish({ status: 'skipped', skipReason: outcome.reason });
      log(`Review run ${run.id} skipped: ${outcome.reason}.`);
      return;
    }
    await vcs.publish(pr, composePublication(outcome));
    await completeStatusCheck({
      conclusion: 'success',
      title: publishedTitle(outcome),
      text: outcome.summary,
    });
    await db.$transaction([
      finish({
        status: 'completed',
        modelName: outcome.model,
        inputTokens: outcome.usage.inputTokens,
        outputTokens: outcome.usage.outputTokens,
      }),
      db.finding.createMany({ data: findingRows(run.id, outcome) }),
      db.llmCall.createMany({ data: llmCallRows(run.id, outcome) }),
    ]);
    log(`Review run ${run.id} completed on ${repository.fullName}#${number}.`);
  } catch (error) {
    await completeStatusCheck({
      conclusion: 'failure',
      title: 'Review run failed',
      text: message(error),
    });
    await finish({ status: 'failed', error: message(error) });
    log(`Review run ${run.id} failed: ${message(error)}`);
  }
}

/** E.g. `2 inline comments, 1 finding in the summary comment`. */
function publishedTitle(outcome: CompletedReviewRun): string {
  const { inline, outsideHunks } = outcome.placement;
  return `${count(inline.length, 'inline comment')}, ${count(outsideHunks.length, 'finding')} in the summary comment`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
