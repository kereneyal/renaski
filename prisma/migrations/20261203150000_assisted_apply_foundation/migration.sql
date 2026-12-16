-- CreateTable
CREATE TABLE "assisted_apply_packet" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "fingerprint" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "readinessChecklist" JSONB NOT NULL,
    "answerDrafts" JSONB NOT NULL,
    "packetSnapshot" JSONB NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assisted_apply_packet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assisted_apply_packet_jobId_idempotencyKey_key" ON "assisted_apply_packet"("jobId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "assisted_apply_packet_jobId_status_createdAt_idx" ON "assisted_apply_packet"("jobId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "assisted_apply_packet" ADD CONSTRAINT "assisted_apply_packet_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
