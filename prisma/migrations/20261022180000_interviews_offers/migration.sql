-- ADR 1016: interviews and offers (spec §7.11).
-- CreateTable
CREATE TABLE "interview_round" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3),
    "interviewers" TEXT,
    "prep" TEXT,
    "questionsAsked" TEXT,
    "feedback" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interview_round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "star_story" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "situation" TEXT,
    "task" TEXT,
    "action" TEXT,
    "result" TEXT,
    "claimIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "star_story_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "baseSalary" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "period" TEXT NOT NULL DEFAULT 'year',
    "bonusAnnual" DOUBLE PRECISION,
    "equity" TEXT,
    "benefits" TEXT,
    "workMode" TEXT,
    "startDate" DATE,
    "decisionBy" DATE,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "interview_round_jobId_idx" ON "interview_round"("jobId");

-- CreateIndex
CREATE INDEX "interview_round_scheduledAt_idx" ON "interview_round"("scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "offer_jobId_key" ON "offer"("jobId");

-- AddForeignKey
ALTER TABLE "interview_round" ADD CONSTRAINT "interview_round_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer" ADD CONSTRAINT "offer_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

