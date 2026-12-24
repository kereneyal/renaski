-- The jobs board's summary statuses (status history and the "No response?"
-- suggestion). Additive: a new table, three columns with defaults, and a
-- trigger that writes one row per change of job.status. Nothing existing is
-- rewritten; jobs stored before this migration have no history, and the
-- board says "Date unavailable" for them rather than guess.

-- AlterTable
ALTER TABLE "job" ADD COLUMN     "noResponseSnoozedUntil" TIMESTAMP(3),
ADD COLUMN     "noResponseMuted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "statusHistorySince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
-- The row that exists now: the moment in UTC, as Prisma writes every DateTime,
-- whatever the session's time zone says.
UPDATE "app_settings" SET "statusHistorySince" = now() AT TIME ZONE 'UTC';

-- CreateTable
CREATE TABLE "job_status_event" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "fromStatus" "JobStatus" NOT NULL,
    "toStatus" "JobStatus" NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL DEFAULT 'auto',

    CONSTRAINT "job_status_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_status_event_jobId_changedAt_idx" ON "job_status_event"("jobId", "changedAt");

-- AddForeignKey
ALTER TABLE "job_status_event" ADD CONSTRAINT "job_status_event_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per change of status, whichever code path made it. The time is
-- written in UTC, as Prisma writes every DateTime. A transaction
-- that sets renaski.status_source = 'manual' (jobs/status-history.ts) marks
-- its changes as the person's; every other change is the system's.
CREATE FUNCTION "job_status_history"() RETURNS trigger AS $$
BEGIN
  INSERT INTO "job_status_event" ("jobId", "fromStatus", "toStatus", "changedAt", "source")
  VALUES (NEW."id", OLD."status", NEW."status", now() AT TIME ZONE 'UTC',
          CASE WHEN current_setting('renaski.status_source', true) = 'manual' THEN 'manual' ELSE 'auto' END);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "job_status_history"
AFTER UPDATE OF "status" ON "job"
FOR EACH ROW
WHEN (OLD."status" IS DISTINCT FROM NEW."status")
EXECUTE FUNCTION "job_status_history"();
