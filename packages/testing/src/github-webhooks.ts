import { createHmac, randomUUID } from 'node:crypto';
import type { FullFakePullRequest } from './fake-github';

/**
 * Webhook deliveries as GitHub sends them to a GitHub App: a JSON body, the event name, a
 * delivery id and the `X-Hub-Signature-256` HMAC of the raw body.
 */

/** The `X-Hub-Signature-256` value GitHub computes for a body with the webhook secret. */
export function signWebhook(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export interface WebhookDelivery {
  headers: Record<string, string>;
  body: string;
}

export interface WebhookDeliveryOptions {
  /** Signs the body with this secret. */
  secret?: string;
  /** Sends this signature as is; `null` sends none. Takes precedence over `secret`. */
  signature?: string | null;
  deliveryId?: string;
}

/** Builds the HTTP request GitHub sends for one webhook delivery. */
export function webhookDelivery(
  event: string,
  payload: unknown,
  options: WebhookDeliveryOptions = {},
): WebhookDelivery {
  const body = JSON.stringify(payload);
  const signature =
    options.signature !== undefined
      ? options.signature
      : options.secret !== undefined
        ? signWebhook(options.secret, body)
        : null;
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'GitHub-Hookshot/fake',
      'x-github-event': event,
      'x-github-delivery': options.deliveryId ?? randomUUID(),
      ...(signature === null ? {} : { 'x-hub-signature-256': signature }),
    },
  };
}

export interface PullRequestPayloadOptions {
  installationId: number;
  /** GitHub's numeric id of the base repository; derived from its name by default. */
  repositoryId?: number;
}

/**
 * The payload of a `pull_request` event for a pull request of the fake GitHub, with the fields
 * CRex reads and a few GitHub always sends.
 */
export function pullRequestPayload(
  action: string,
  pr: FullFakePullRequest,
  options: PullRequestPayloadOptions,
) {
  const fullName = `${pr.owner}/${pr.repo}`;
  const repository = {
    id: options.repositoryId ?? repositoryIdOf(fullName),
    name: pr.repo,
    full_name: fullName,
    owner: { login: pr.owner },
    private: false,
  };
  const headRepository =
    pr.headRepo === fullName
      ? repository
      : {
          id: repositoryIdOf(pr.headRepo),
          name: pr.headRepo.split('/')[1],
          full_name: pr.headRepo,
          owner: { login: pr.headRepo.split('/')[0] },
          private: false,
        };
  return {
    action,
    number: pr.number,
    pull_request: {
      number: pr.number,
      state: 'open',
      title: pr.title,
      body: pr.body,
      draft: pr.draft,
      user: { login: pr.author, type: 'User' },
      base: { ref: 'main', sha: pr.baseSha, repo: repository },
      head: { ref: 'feature', sha: pr.headSha, repo: headRepository },
    },
    repository,
    installation: { id: options.installationId },
    sender: { login: pr.author, type: 'User' },
  };
}

/** A stable fake numeric id for a repository name. */
function repositoryIdOf(fullName: string): number {
  let hash = 0;
  for (const char of fullName) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_000_007;
  return hash;
}
