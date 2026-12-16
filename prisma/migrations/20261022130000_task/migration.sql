-- ADR 1010: follow-ups the person sets, shown on /today.
CREATE TABLE "task" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER,
    "title" TEXT NOT NULL,
    "dueOn" DATE NOT NULL,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "task_doneAt_dueOn_idx" ON "task"("doneAt", "dueOn");
CREATE INDEX "task_jobId_idx" ON "task"("jobId");

ALTER TABLE "task" ADD CONSTRAINT "task_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
