-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN "telemetryConsent" JSONB;

-- CreateTable
CREATE TABLE "telemetry_outbox" (
    "id" SERIAL NOT NULL,
    "purpose" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,

    CONSTRAINT "telemetry_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "telemetry_outbox_eventId_key" ON "telemetry_outbox"("eventId");

-- CreateIndex
CREATE INDEX "telemetry_outbox_purpose_nextAttemptAt_idx" ON "telemetry_outbox"("purpose", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "telemetry_outbox_expiresAt_idx" ON "telemetry_outbox"("expiresAt");
