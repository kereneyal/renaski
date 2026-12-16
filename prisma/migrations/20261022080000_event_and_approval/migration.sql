-- ADR 1003 (activity log) and ADR 1004 (approval queue).
-- CreateTable
CREATE TABLE "event" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "beforeRef" TEXT,
    "afterRef" TEXT,
    "correlationId" TEXT,
    "model" TEXT,
    "promptVersion" INTEGER,
    "details" JSONB,

    CONSTRAINT "event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval" (
    "id" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "recipient" TEXT,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "risks" JSONB NOT NULL DEFAULT '[]',
    "reversible" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "executingAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "result" TEXT,
    "correlationId" TEXT,

    CONSTRAINT "approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "event_at_idx" ON "event"("at");

-- CreateIndex
CREATE INDEX "event_entityType_entityId_at_idx" ON "event"("entityType", "entityId", "at");

-- CreateIndex
CREATE INDEX "event_correlationId_idx" ON "event"("correlationId");

-- CreateIndex
CREATE UNIQUE INDEX "approval_idempotencyKey_key" ON "approval"("idempotencyKey");

-- CreateIndex
CREATE INDEX "approval_status_createdAt_idx" ON "approval"("status", "createdAt");

