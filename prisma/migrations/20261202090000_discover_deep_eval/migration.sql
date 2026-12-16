-- CreateTable
CREATE TABLE "discover_fit_evaluation" (
    "id" SERIAL NOT NULL,
    "discoverResultId" INTEGER NOT NULL,
    "profileId" INTEGER NOT NULL,
    "listingId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "privacyDigest" TEXT NOT NULL,
    "fitFingerprint" TEXT,
    "fitVersion" TEXT NOT NULL,
    "evidenceDigest" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "output" JSONB,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "costMicroUsd" INTEGER,
    "accountingState" TEXT NOT NULL DEFAULT 'PENDING',
    "reservedCostMicroUsd" INTEGER,
    "aiCallId" INTEGER,
    "reconciledAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorSummary" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discover_fit_evaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discover_fit_consent" (
    "id" SERIAL NOT NULL,
    "discoverResultId" INTEGER NOT NULL,
    "tokenDigest" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "privacyVersion" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "maxInputTokens" INTEGER NOT NULL,
    "maxOutputTokens" INTEGER NOT NULL,
    "maxCostMicroUsd" INTEGER,
    "sessionContext" TEXT NOT NULL DEFAULT 'default',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discover_fit_consent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discover_fit_evaluation_discoverResultId_idempotencyKey_key" ON "discover_fit_evaluation"("discoverResultId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "discover_fit_evaluation_discoverResultId_createdAt_idx" ON "discover_fit_evaluation"("discoverResultId", "createdAt");

-- CreateIndex
CREATE INDEX "discover_fit_evaluation_accountingState_createdAt_idx" ON "discover_fit_evaluation"("accountingState", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "discover_fit_evaluation_one_running_idx" ON "discover_fit_evaluation"("discoverResultId") WHERE "status" = 'RUNNING';

-- CreateIndex
CREATE UNIQUE INDEX "discover_fit_consent_tokenDigest_key" ON "discover_fit_consent"("tokenDigest");

-- CreateIndex
CREATE INDEX "discover_fit_consent_discoverResultId_createdAt_idx" ON "discover_fit_consent"("discoverResultId", "createdAt");

-- CreateIndex
CREATE INDEX "discover_fit_consent_expiresAt_idx" ON "discover_fit_consent"("expiresAt");

-- AddForeignKey
ALTER TABLE "discover_fit_evaluation" ADD CONSTRAINT "discover_fit_evaluation_discoverResultId_fkey" FOREIGN KEY ("discoverResultId") REFERENCES "discover_result"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discover_fit_consent" ADD CONSTRAINT "discover_fit_consent_discoverResultId_fkey" FOREIGN KEY ("discoverResultId") REFERENCES "discover_result"("id") ON DELETE CASCADE ON UPDATE CASCADE;
