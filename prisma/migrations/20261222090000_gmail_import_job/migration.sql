-- CreateTable
CREATE TABLE "gmail_import_job" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "runId" INTEGER NOT NULL,
    "ingestion" TEXT NOT NULL,
    "messageProvider" TEXT NOT NULL,
    "relevance" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gmail_import_job_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gmail_import_job_jobId_key" ON "gmail_import_job"("jobId");

-- CreateIndex
CREATE INDEX "gmail_import_job_runId_idx" ON "gmail_import_job"("runId");

-- AddForeignKey
ALTER TABLE "gmail_import_job" ADD CONSTRAINT "gmail_import_job_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gmail_import_job" ADD CONSTRAINT "gmail_import_job_runId_fkey" FOREIGN KEY ("runId") REFERENCES "gmail_import_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

