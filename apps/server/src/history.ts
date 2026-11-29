import type { CompletedReviewRun, Finding } from '@crex/core';
import type { Prisma, PrismaClient } from '@crex/db';
import { GITHUB_CONNECTION } from './review-runs';
import type { ReceivedDelivery } from './webhooks';

/**
 * The review run history of a completed review run (D50, D60): every finding with where it
 * went and why it is not an inline comment.
 */
export function findingRows(
  reviewRunId: string,
  outcome: CompletedReviewRun,
): Prisma.FindingCreateManyInput[] {
  const { inline, outsideHunks, dropped } = outcome.placement;
  const row = (finding: Finding) => ({
    reviewRunId,
    file: finding.file,
    startLine: finding.startLine,
    endLine: finding.endLine,
    severity: finding.severity,
    category: finding.category,
    title: finding.title,
    body: finding.body,
    confidence: finding.confidence,
  });
  return [
    ...inline.map((finding) => ({ ...row(finding), placement: 'inline_comment' as const })),
    ...outsideHunks.map((finding) => ({
      ...row(finding),
      placement: 'summary_comment' as const,
      reason: 'outside_hunks' as const,
    })),
    ...dropped.map(({ finding, cause }) => ({
      ...row(finding),
      placement: 'dropped' as const,
      reason: cause,
    })),
  ];
}

/** Every model call of a completed review run, with the model that answered it. */
export function llmCallRows(
  reviewRunId: string,
  outcome: CompletedReviewRun,
): Prisma.LlmCallCreateManyInput[] {
  return outcome.modelCalls.map((call) => ({
    reviewRunId,
    role: call.role,
    modelName: outcome.model,
    inputTokens: call.inputTokens,
    outputTokens: call.outputTokens,
    latencyMs: call.latencyMs,
  }));
}

/** Stores a correctly signed webhook delivery of the `github` connection (D50, D63). */
export async function recordDelivery(db: PrismaClient, delivery: ReceivedDelivery): Promise<void> {
  await db.webhookDelivery.create({
    data: {
      connectionId: GITHUB_CONNECTION,
      deliveryId: delivery.deliveryId,
      event: delivery.event,
      action: delivery.action ?? null,
      receivedAt: delivery.receivedAt,
      outcome: delivery.outcome,
      reviewRunId: delivery.reviewRunId ?? null,
    },
  });
}
