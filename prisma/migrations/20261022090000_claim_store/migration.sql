-- ADR 1006: the candidate truth store (spec §6.2).
-- CreateTable
CREATE TABLE "claim" (
    "id" SERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "canonicalText" TEXT NOT NULL,
    "employer" TEXT,
    "role" TEXT,
    "project" TEXT,
    "startDate" TEXT,
    "endDate" TEXT,
    "metrics" JSONB NOT NULL DEFAULT '[]',
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "confidence" DOUBLE PRECISION,
    "verificationStatus" TEXT NOT NULL DEFAULT 'draft',
    "approvedVariants" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sensitivity" TEXT NOT NULL DEFAULT 'normal',
    "externalUseAllowed" BOOLEAN NOT NULL DEFAULT true,
    "origin" TEXT NOT NULL,
    "textKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_version" (
    "id" SERIAL NOT NULL,
    "claimId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "approvalId" INTEGER,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_version_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "claim_verificationStatus_type_idx" ON "claim"("verificationStatus", "type");

-- CreateIndex
CREATE INDEX "claim_textKey_idx" ON "claim"("textKey");

-- CreateIndex
CREATE UNIQUE INDEX "claim_version_claimId_version_key" ON "claim_version"("claimId", "version");

-- AddForeignKey
ALTER TABLE "claim_version" ADD CONSTRAINT "claim_version_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

