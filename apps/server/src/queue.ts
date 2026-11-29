import type { ReviewTrigger } from '@crex/vcs';
import { PgBoss } from 'pg-boss';
import type { Log } from './log';

/** The pg-boss queue whose jobs perform review runs. */
export const REVIEW_RUN_QUEUE = 'review-run';

/** A `review-run` job carries only the id of its review run; the row holds the rest. */
export interface ReviewRunJob {
  reviewRunId: string;
}

/**
 * Options of the `review-run` queue (D64). A failed review run is never retried by pg-boss:
 * it may have published half of its publication, and Redeliver is the rerun (D63).
 */
const REVIEW_RUN_QUEUE_OPTIONS = {
  retryLimit: 0,
  expireInSeconds: 900,
  // A worker that stops sending heartbeats loses its job after about a minute and a half, and
  // cleanup ends the review run (D64). pg-boss workers refresh it every 15 seconds.
  heartbeatSeconds: 30,
  // LISTEN/NOTIFY wakes the worker as soon as a webhook queues a job; polling stays as backup.
  notify: true,
};

/**
 * The key of a `review-run` job. With policy `exclusive` pg-boss holds one job per key in
 * `created`, `retry` or `active`, so the same pull request, head commit and trigger is never
 * reviewed twice at the same time (D64). The delivery id is not part of it (D63).
 */
export function reviewRunKey(key: {
  repositoryId: string;
  number: number;
  headSha: string;
  trigger: ReviewTrigger;
}): string {
  return `${key.repositoryId}#${key.number}@${key.headSha}:${key.trigger}`;
}

/**
 * Starts pg-boss on the CRex database. pg-boss creates and migrates its own `pgboss` schema;
 * the Prisma migrations never touch it (spec 13). Queue options are set here.
 */
export async function startQueue(databaseUrl: string, log: Log): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: databaseUrl, useListenNotify: true });
  boss.on('error', (error) => log(`Queue error: ${error.message}`));
  await boss.start();
  // createQueue leaves an existing queue as it is, so the options are updated after it.
  await boss.createQueue(REVIEW_RUN_QUEUE, { policy: 'exclusive', ...REVIEW_RUN_QUEUE_OPTIONS });
  await boss.updateQueue(REVIEW_RUN_QUEUE, REVIEW_RUN_QUEUE_OPTIONS);
  const queue = await boss.getQueue(REVIEW_RUN_QUEUE);
  if (queue?.policy !== 'exclusive') {
    // pg-boss cannot change the policy of a queue; without `exclusive` one key could run twice.
    await boss.stop({ graceful: false });
    throw new Error(
      `The pg-boss queue "${REVIEW_RUN_QUEUE}" has policy "${queue?.policy}" instead of "exclusive". Delete it (pgboss.queue) and start again.`,
    );
  }
  return boss;
}
