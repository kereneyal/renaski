-- ADR 1026: local notices and their preferences.
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "noticePrefs" JSONB;

-- CreateTable
CREATE TABLE "notice" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "company" TEXT,
    "jobId" INTEGER,
    "taskId" INTEGER,
    "fit" INTEGER,
    "dueOn" DATE,
    "deliverAfter" TIMESTAMP(3) NOT NULL,
    "viaDigest" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notice_dedupKey_key" ON "notice"("dedupKey");

-- CreateIndex
CREATE INDEX "notice_deliverAfter_idx" ON "notice"("deliverAfter");

-- CreateIndex
CREATE INDEX "notice_jobId_idx" ON "notice"("jobId");

-- CreateIndex
CREATE INDEX "notice_taskId_idx" ON "notice"("taskId");

-- AddForeignKey
ALTER TABLE "notice" ADD CONSTRAINT "notice_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice" ADD CONSTRAINT "notice_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

