import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PrRef } from '@crex/core';

/** One webhook delivery as it arrived over HTTP. */
export interface GitHubWebhookRequest {
  /** `X-GitHub-Event`. */
  event: string | undefined;
  /** `X-Hub-Signature-256`. */
  signature: string | undefined;
  /** The raw request body, exactly as received: the signature covers these bytes. */
  body: Uint8Array;
}

/** Pull request actions that start a review run in M2 (D47). */
export const REVIEW_TRIGGERS = ['opened', 'reopened', 'ready_for_review'] as const;
export type ReviewTrigger = (typeof REVIEW_TRIGGERS)[number];

/** A pull request event CRex acts on, with what the server records about it. */
export interface PullRequestEvent {
  type: 'pull_request';
  trigger: ReviewTrigger;
  pr: PrRef;
  repository: {
    /** GitHub's numeric repository id, as text. */
    externalId: string;
    /** `owner/name`. */
    fullName: string;
  };
  /** The App installation the delivery came through. */
  installationId: number;
  baseSha: string;
  headSha: string;
}

/** What a correctly signed delivery is about. */
export type GitHubWebhook =
  | PullRequestEvent
  /** An event or action CRex does not act on. */
  | { type: 'ignored'; event: string; action: string | undefined };

/** The delivery's `X-Hub-Signature-256` is missing or does not match the body. */
export class WebhookSignatureError extends Error {
  override readonly name = 'WebhookSignatureError';
}

/** The delivery is correctly signed but its body is not a payload CRex can read. */
export class WebhookPayloadError extends Error {
  override readonly name = 'WebhookPayloadError';
}

/**
 * Verifies a GitHub webhook delivery and turns it into a normalized event. The signature is an
 * HMAC-SHA256 of the raw body with the webhook secret, compared in constant time; a delivery
 * that fails it throws `WebhookSignatureError` before anything in it is read.
 */
export function parseGitHubWebhook(secret: string, request: GitHubWebhookRequest): GitHubWebhook {
  verifySignature(secret, request);

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(request.body).toString('utf8'));
  } catch {
    throw new WebhookPayloadError('The webhook body is not JSON.');
  }
  const event = request.event ?? '';
  const action =
    isRecord(payload) && typeof payload.action === 'string' ? payload.action : undefined;
  if (event !== 'pull_request' || !isTrigger(action)) return { type: 'ignored', event, action };
  return pullRequestEvent(action, payload);
}

function verifySignature(secret: string, request: GitHubWebhookRequest): void {
  const received = /^sha256=([0-9a-f]{64})$/i.exec(request.signature ?? '')?.[1];
  if (!received) throw new WebhookSignatureError('The X-Hub-Signature-256 header is missing.');
  const expected = createHmac('sha256', secret).update(request.body).digest();
  if (!timingSafeEqual(expected, Buffer.from(received, 'hex'))) {
    throw new WebhookSignatureError('The X-Hub-Signature-256 header does not match the body.');
  }
}

function pullRequestEvent(trigger: ReviewTrigger, payload: unknown): PullRequestEvent {
  const pr = field(payload, 'pull_request');
  const repository = field(payload, 'repository');
  const fullName = String(field(repository, 'full_name'));
  const [owner, name] = fullName.split('/');
  if (!owner || !name) throw new WebhookPayloadError(`Unexpected repository name "${fullName}".`);
  return {
    type: 'pull_request',
    trigger,
    pr: { repo: { owner, name }, number: Number(field(pr, 'number')) },
    repository: { externalId: String(field(repository, 'id')), fullName },
    installationId: Number(field(field(payload, 'installation'), 'id')),
    baseSha: String(field(field(pr, 'base'), 'sha')),
    headSha: String(field(field(pr, 'head'), 'sha')),
  };
}

/** A field the payload must have; a missing one makes the delivery unreadable. */
function field(value: unknown, key: string): unknown {
  if (!isRecord(value) || value[key] === undefined || value[key] === null) {
    throw new WebhookPayloadError(`The webhook payload has no "${key}".`);
  }
  return value[key];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTrigger(action: string | undefined): action is ReviewTrigger {
  return (REVIEW_TRIGGERS as readonly (string | undefined)[]).includes(action);
}
