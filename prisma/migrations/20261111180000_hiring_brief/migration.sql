-- ADR 1059: the Hiring Intelligence Brief, one row per generated version.
CREATE TABLE "hiring_brief" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "brief" TEXT NOT NULL,
    "evidenceRefs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hiring_brief_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "hiring_brief_jobId_idx" ON "hiring_brief"("jobId");

ALTER TABLE "hiring_brief" ADD CONSTRAINT "hiring_brief_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
