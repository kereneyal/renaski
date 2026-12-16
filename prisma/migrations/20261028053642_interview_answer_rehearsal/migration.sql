-- CreateTable
CREATE TABLE "interview_rehearsal" (
    "id" SERIAL NOT NULL,
    "roundId" INTEGER NOT NULL,
    "jobId" INTEGER NOT NULL,
    "promptId" INTEGER,
    "question" TEXT NOT NULL,
    "questionKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "answer" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "structure" TEXT NOT NULL,
    "relevance" TEXT NOT NULL,
    "strengths" TEXT NOT NULL,
    "risky" TEXT NOT NULL,
    "missing" TEXT NOT NULL,
    "improved" TEXT NOT NULL,
    "evidenceRefs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interview_rehearsal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "interview_rehearsal_roundId_idx" ON "interview_rehearsal"("roundId");

-- CreateIndex
CREATE INDEX "interview_rehearsal_roundId_questionKey_idx" ON "interview_rehearsal"("roundId", "questionKey");

-- AddForeignKey
ALTER TABLE "interview_rehearsal" ADD CONSTRAINT "interview_rehearsal_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "interview_round"("id") ON DELETE CASCADE ON UPDATE CASCADE;

