import type { StatusCheckResult } from '@crex/core';
import type { Prisma, PrismaClient } from '@crex/db';

/** Where a review run that has not finished yet is: `queued` or `running`. */
export const UNFINISHED: Prisma.EnumReviewRunStatusFilter = { in: ['queued', 'running'] };

/** The error of a review run whose worker died, hung past shutdown or lost its job (D64, D68). */
export const WORKER_STOPPED = 'worker stopped';

/** The status check result of a review run that failed with `error`. */
export function failedCheck(error: string): StatusCheckResult {
  return { conclusion: 'failure', title: 'Review run failed', text: error };
}

/** What `end` may need of the locked review run. */
export interface LockedReviewRun {
  statusCheckId: string | null;
}

/** Long enough for `end` to complete a status check on GitHub. */
const END_TIMEOUT_MS = 60_000;

/**
 * Ends a review run that is still `queued` or `running`, holding its row locked meanwhile, so
 * the worker and cleanup never both end it and one never overwrites the other's status check.
 * `end` completes the status check, if the review run started one, then writes the final
 * status through `tx`. Returns false, without calling `end`, when the review run has ended.
 */
export async function endUnfinishedReviewRun(
  db: PrismaClient,
  reviewRunId: string,
  end: (tx: Prisma.TransactionClient, run: LockedReviewRun) => Promise<void>,
): Promise<boolean> {
  return db.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<(LockedReviewRun & { status: string })[]>`
        SELECT status::text AS status, "statusCheckId"
        FROM review_runs WHERE id = ${reviewRunId} FOR UPDATE`;
      if (row?.status !== 'queued' && row?.status !== 'running') return false;
      await end(tx, { statusCheckId: row.statusCheckId });
      return true;
    },
    { timeout: END_TIMEOUT_MS },
  );
}
