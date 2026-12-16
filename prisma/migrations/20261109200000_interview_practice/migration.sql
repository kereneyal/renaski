-- ADR 1058: text interview practice sessions, one row per session.
CREATE TABLE "interview_practice" (
    "id" SERIAL NOT NULL,
    "roundId" INTEGER NOT NULL,
    "jobId" INTEGER NOT NULL,
    "packId" INTEGER,
    "audience" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'open',
    "turns" TEXT NOT NULL,
    "feedback" TEXT,
    "model" TEXT NOT NULL DEFAULT '',
    "rev" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interview_practice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "interview_practice_roundId_idx" ON "interview_practice"("roundId");

ALTER TABLE "interview_practice" ADD CONSTRAINT "interview_practice_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "interview_round"("id") ON DELETE CASCADE ON UPDATE CASCADE;
