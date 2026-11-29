import {
  parseGitHubWebhook,
  WebhookPayloadError,
  WebhookSignatureError,
  type PullRequestEvent,
} from '@crex/vcs';
import { Hono } from 'hono';
import type { Log } from './log';

export interface WebhookDeps {
  /** `CREX_GITHUB_WEBHOOK_SECRET`. */
  githubSecret: string;
  /** Records and queues a review run for a pull request event. */
  queueReviewRun: (event: PullRequestEvent) => Promise<unknown>;
  log: Log;
}

/**
 * Webhook endpoints, mounted at `/webhooks`. M2 has one connection, `github`, defined by the
 * environment, so its URL is `/webhooks/github` (D58). Every answer comes before any review
 * work: `202` once the job is queued or the event is ignored, `401` for a bad signature.
 */
export function createWebhookRoutes(deps: WebhookDeps): Hono {
  return new Hono().post('/github', async (c) => {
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

    if (webhook.type === 'ignored') {
      const what = webhook.action ? `${webhook.event}.${webhook.action}` : webhook.event;
      deps.log(`Ignored webhook delivery ${deliveryId} (${what}).`);
      return c.json({ status: 'ignored' }, 202);
    }
    await deps.queueReviewRun(webhook);
    return c.json({ status: 'queued' }, 202);
  });
}
