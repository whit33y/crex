import {
  parseGitHubWebhook,
  WebhookPayloadError,
  WebhookSignatureError,
  type PullRequestEvent,
} from '@crex/vcs';
import { Hono } from 'hono';
import type { DeliveryStore } from './deliveries';
import type { Log } from './log';
import type { QueueReviewRunResult } from './review-runs';

export interface WebhookDeps {
  /** `CREX_GITHUB_WEBHOOK_SECRET`. */
  githubSecret: string;
  /** Records and queues a review run for a pull request event, unless its key is taken. */
  queueReviewRun: (event: PullRequestEvent) => Promise<QueueReviewRunResult>;
  /** Keeps correctly signed deliveries in the review run history (D50). */
  deliveries: DeliveryStore;
  log: Log;
}

/**
 * Webhook endpoints, mounted at `/webhooks`. M2 has one connection, `github`, defined by the
 * environment, so its URL is `/webhooks/github` (D58). Every answer comes before any review
 * work: `202` once the job is queued, already queued or the event is ignored, `401` for a bad
 * signature, `500` when the job cannot be queued (the delivery stays stored, without an
 * outcome, so GitHub's Redeliver can try again).
 */
export function createWebhookRoutes(deps: WebhookDeps): Hono {
  return new Hono().post('/github', async (c) => {
    const receivedAt = new Date();
    const deliveryId = c.req.header('x-github-delivery') ?? 'unknown';
    let webhook;
    try {
      webhook = parseGitHubWebhook(deps.githubSecret, {
        event: c.req.header('x-github-event'),
        signature: c.req.header('x-hub-signature-256'),
        body: new Uint8Array(await c.req.arrayBuffer()),
      });
    } catch (error) {
      if (error instanceof WebhookSignatureError) {
        // A log line, not a database row, so unsigned traffic cannot fill the database.
        deps.log(`Rejected webhook delivery ${deliveryId}: ${error.message}`);
        return c.json({ error: 'Invalid signature' }, 401);
      }
      if (error instanceof WebhookPayloadError) {
        deps.log(`Unreadable webhook delivery ${deliveryId}: ${error.message}`);
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }

    const delivery =
      webhook.type === 'ignored'
        ? { deliveryId, event: webhook.event, action: webhook.action, receivedAt }
        : { deliveryId, event: 'pull_request', action: webhook.trigger, receivedAt };
    if (webhook.type === 'ignored') {
      const what = webhook.action ? `${webhook.event}.${webhook.action}` : webhook.event;
      await deps.deliveries.record(delivery, { outcome: 'ignored' });
      deps.log(`Ignored webhook delivery ${deliveryId} (${what}).`);
      return c.json({ status: 'ignored' }, 202);
    }
    // Stored first (D51): a delivery whose job cannot be queued is still in the history.
    const stored = await deps.deliveries.record(delivery);
    const queued = await deps.queueReviewRun(webhook);
    await deps.deliveries.settle(stored, queued);
    if (queued.outcome === 'already_queued') {
      // Not an error: GitHub sent the same event twice, or a Redeliver came while it runs (D63).
      deps.log(`Webhook delivery ${deliveryId}: a review run for it is already queued.`);
      return c.json({ status: 'already_queued' }, 202);
    }
    return c.json({ status: 'queued' }, 202);
  });
}
