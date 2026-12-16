-- ADR 1057: the career story bank (additive columns on star_story) and the
-- per-round interview story pack. Every new column has a default, so stored
-- stories read as drafts with no evidence linked.
ALTER TABLE "star_story" ADD COLUMN "challenge" TEXT,
ADD COLUMN "lessons" TEXT,
ADD COLUMN "competencies" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "careerItemIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'draft',
ADD COLUMN "verifiedAt" TIMESTAMP(3),
ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'manual',
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

CREATE INDEX "star_story_status_idx" ON "star_story"("status");

CREATE TABLE "interview_story_pack" (
    "id" SERIAL NOT NULL,
    "roundId" INTEGER NOT NULL,
    "jobId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "interviewerName" TEXT,
    "interviewerRole" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "answerLength" TEXT NOT NULL DEFAULT 'standard',
    "brief" TEXT NOT NULL,
    "pack" TEXT NOT NULL,
    "evidenceRefs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interview_story_pack_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "interview_story_pack_roundId_idx" ON "interview_story_pack"("roundId");

ALTER TABLE "interview_story_pack" ADD CONSTRAINT "interview_story_pack_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "interview_round"("id") ON DELETE CASCADE ON UPDATE CASCADE;
