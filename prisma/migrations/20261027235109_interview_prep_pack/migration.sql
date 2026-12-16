-- CreateTable
CREATE TABLE "interview_prep" (
    "id" SERIAL NOT NULL,
    "roundId" INTEGER NOT NULL,
    "jobId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT NOT NULL,
    "roleSummary" TEXT NOT NULL,
    "fitPoints" TEXT NOT NULL,
    "likelyQuestions" TEXT NOT NULL,
    "suggestedStories" TEXT NOT NULL,
    "gapsRisks" TEXT NOT NULL,
    "questionsToAsk" TEXT NOT NULL,
    "evidenceRefs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interview_prep_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "interview_prep_roundId_idx" ON "interview_prep"("roundId");

-- AddForeignKey
ALTER TABLE "interview_prep" ADD CONSTRAINT "interview_prep_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "interview_round"("id") ON DELETE CASCADE ON UPDATE CASCADE;
