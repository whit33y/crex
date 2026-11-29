import { PgBoss } from 'pg-boss';
import type { Log } from './log';

/** The pg-boss queue whose jobs perform review runs. */
export const REVIEW_RUN_QUEUE = 'review-run';

/** A `review-run` job carries only the id of its review run; the row holds the rest. */
export interface ReviewRunJob {
  reviewRunId: string;
}

/**
 * Starts pg-boss on the CRex database. pg-boss creates and migrates its own `pgboss` schema;
 * the Prisma migrations never touch it (spec 13). Queue options are set here.
 */
export async function startQueue(databaseUrl: string, log: Log): Promise<PgBoss> {
  // LISTEN/NOTIFY wakes the worker as soon as a webhook queues a job; polling stays as backup.
  const boss = new PgBoss({ connectionString: databaseUrl, useListenNotify: true });
  boss.on('error', (error) => log(`Queue error: ${error.message}`));
  await boss.start();
  await boss.createQueue(REVIEW_RUN_QUEUE, { notify: true });
  return boss;
}
