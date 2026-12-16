-- ADR 1014: research facts about a company (spec §6.7).
-- CreateTable
CREATE TABLE "research_fact" (
    "id" SERIAL NOT NULL,
    "employerKey" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "jobId" INTEGER,
    "subject" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "sourceTitle" TEXT,
    "sourceDate" TIMESTAMP(3),
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "origin" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "retiredAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_fact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "research_fact_employerKey_idx" ON "research_fact"("employerKey");

-- CreateIndex
CREATE INDEX "research_fact_jobId_idx" ON "research_fact"("jobId");

-- AddForeignKey
ALTER TABLE "research_fact" ADD CONSTRAINT "research_fact_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
