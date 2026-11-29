-- CreateEnum
CREATE TYPE "FindingPlacement" AS ENUM ('inline_comment', 'summary_comment', 'dropped');

-- CreateEnum
CREATE TYPE "FindingReason" AS ENUM ('outside_hunks', 'not_in_diff', 'ignored');

-- CreateEnum
CREATE TYPE "LlmCallRole" AS ENUM ('review', 'summary');

-- CreateEnum
CREATE TYPE "WebhookDeliveryOutcome" AS ENUM ('queued', 'ignored');

-- CreateTable
CREATE TABLE "findings" (
    "id" TEXT NOT NULL,
    "reviewRunId" TEXT NOT NULL,
    "file" TEXT NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "placement" "FindingPlacement" NOT NULL,
    "reason" "FindingReason",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "llm_calls" (
    "id" TEXT NOT NULL,
    "reviewRunId" TEXT NOT NULL,
    "role" "LlmCallRole" NOT NULL,
    "modelName" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "llm_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "action" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "WebhookDeliveryOutcome" NOT NULL,
    "reviewRunId" TEXT,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "findings_reviewRunId_idx" ON "findings"("reviewRunId");

-- CreateIndex
CREATE INDEX "llm_calls_reviewRunId_idx" ON "llm_calls"("reviewRunId");

-- CreateIndex
CREATE INDEX "webhook_deliveries_connectionId_deliveryId_idx" ON "webhook_deliveries"("connectionId", "deliveryId");

-- CreateIndex
CREATE INDEX "webhook_deliveries_reviewRunId_idx" ON "webhook_deliveries"("reviewRunId");

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_reviewRunId_fkey" FOREIGN KEY ("reviewRunId") REFERENCES "review_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_reviewRunId_fkey" FOREIGN KEY ("reviewRunId") REFERENCES "review_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_reviewRunId_fkey" FOREIGN KEY ("reviewRunId") REFERENCES "review_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
