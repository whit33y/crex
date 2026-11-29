import type { PrismaClient } from '@crex/db';
import { GITHUB_CONNECTION } from './github-connection';

/** A correctly signed webhook delivery, as it arrived. */
export interface ReceivedDelivery {
  deliveryId: string;
  event: string;
  action: string | undefined;
  receivedAt: Date;
}

/** What CRex did with a delivery: queued a review run, found its key taken, or ignored it. */
export type DeliveryOutcome =
  | { outcome: 'queued'; reviewRunId: string }
  | { outcome: 'already_queued' }
  | { outcome: 'ignored' };

/** Where the webhook routes keep correctly signed deliveries (D50, D63). */
export interface DeliveryStore {
  /**
   * Stores a delivery before anything is done with it (D51) and returns its row id. An
   * outcome given here is final; without one, the delivery waits for `settle`.
   */
  record(delivery: ReceivedDelivery, outcome?: DeliveryOutcome): Promise<string>;
  /** Sets the outcome of a stored delivery, with the review run it queued. */
  settle(id: string, outcome: DeliveryOutcome): Promise<void>;
}

/** Deliveries of the `github` connection in the CRex database. */
export function createDeliveryStore(db: PrismaClient): DeliveryStore {
  return {
    async record(delivery, outcome) {
      const row = await db.webhookDelivery.create({
        data: {
          connectionId: GITHUB_CONNECTION,
          deliveryId: delivery.deliveryId,
          event: delivery.event,
          action: delivery.action ?? null,
          receivedAt: delivery.receivedAt,
          ...(outcome ? outcomeColumns(outcome) : {}),
        },
      });
      return row.id;
    },
    async settle(id, outcome) {
      await db.webhookDelivery.update({ where: { id }, data: outcomeColumns(outcome) });
    },
  };
}

function outcomeColumns(outcome: DeliveryOutcome) {
  return {
    outcome: outcome.outcome,
    reviewRunId: outcome.outcome === 'queued' ? outcome.reviewRunId : null,
  };
}
