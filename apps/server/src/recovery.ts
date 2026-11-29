import type { PrismaClient } from '@crex/db';
import type { GitHubApp } from '@crex/vcs';
import type { PgBoss } from 'pg-boss';
import { installationOf, repoRefOf } from './github-connection';
import { message, type Log } from './log';
import { REVIEW_RUN_QUEUE } from './queue';
import {
  endUnfinishedReviewRun,
  failedCheck,
  UNFINISHED,
  WORKER_STOPPED,
} from './review-run-status';

/** A minute between cleanup passes (D64). */
const CLEANUP_INTERVAL_MS = 60_000;

export interface CleanupDeps {
  db: PrismaClient;
  boss: PgBoss;
  github: GitHubApp;
  log: Log;
}

/**
 * Ends every review run in `queued` or `running` whose job pg-boss has failed (a missed
 * heartbeat, the expiry, or a shutdown that ran out of time): its status check completes as
 * `failure` and the run becomes `failed` with "worker stopped". Finished review runs are never
 * read, let alone changed. Redeliver reruns such a pull request (D63).
 */
export async function cleanUpStoppedReviewRuns(deps: CleanupDeps): Promise<void> {
  const { db, boss, log } = deps;
  const candidates = await db.reviewRun.findMany({
    where: { status: UNFINISHED, jobId: { not: null } },
    include: { pullRequest: { include: { repository: true } } },
  });
  for (const run of candidates) {
    const [job] = await boss.findJobs(REVIEW_RUN_QUEUE, { id: run.jobId! });
    if (job?.state !== 'failed') continue;

    const { repository } = run.pullRequest;
    // Only a run that is still unfinished: a worker may have ended it in the meantime.
    const ended = await endUnfinishedReviewRun(db, run.id, async (tx, { statusCheckId }) => {
      if (statusCheckId !== null) {
        try {
          await installationOf(deps.github, repository).completeStatusCheck(
            repoRefOf(repository),
            statusCheckId,
            failedCheck(WORKER_STOPPED),
          );
        } catch (error) {
          log(`Review run ${run.id}: could not complete the status check: ${message(error)}`);
        }
      }
      await tx.reviewRun.update({
        where: { id: run.id },
        data: { status: 'failed', error: WORKER_STOPPED, finishedAt: new Date() },
      });
    });
    if (ended) log(`Review run ${run.id} failed: ${WORKER_STOPPED}.`);
  }
}

/**
 * Runs the cleanup now and then every `intervalMs` until the returned function is called.
 * A pass that fails is logged; the next one tries again.
 */
export async function startCleanup(
  deps: CleanupDeps,
  intervalMs = CLEANUP_INTERVAL_MS,
): Promise<() => Promise<void>> {
  let pass: Promise<void> | undefined;
  const runPass = () => {
    // One pass at a time: a tick that finds a pass still going is skipped.
    pass ??= cleanUpStoppedReviewRuns(deps)
      .catch((error: unknown) =>
        deps.log(`Cleanup of stopped review runs failed: ${message(error)}`),
      )
      .finally(() => (pass = undefined));
    return pass;
  };
  await runPass();
  const timer = setInterval(() => void runPass(), intervalMs);
  return async () => {
    clearInterval(timer);
    await pass;
  };
}
