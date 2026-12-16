-- AlterTable
ALTER TABLE "interview_round" ADD COLUMN     "followUps" TEXT;

-- AlterTable
ALTER TABLE "task" ADD COLUMN     "interviewRoundId" INTEGER;

-- CreateIndex
CREATE INDEX "task_interviewRoundId_idx" ON "task"("interviewRoundId");

-- AddForeignKey
ALTER TABLE "task" ADD CONSTRAINT "task_interviewRoundId_fkey" FOREIGN KEY ("interviewRoundId") REFERENCES "interview_round"("id") ON DELETE CASCADE ON UPDATE CASCADE;
