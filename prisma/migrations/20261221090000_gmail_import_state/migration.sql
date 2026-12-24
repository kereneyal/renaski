-- ADR 1027 / 1041 addendum (2026-12-21), Phase 2: Gmail automatic import
-- state. Additive only. The new column is NULL for every install, so an
-- upgrade consents to nothing and starts nothing: the feature flag is off
-- in code. The run table holds operational metadata only (no subject,
-- sender, body, snippet, Gmail id, URL, company or title).
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "gmailImport" JSONB;

-- CreateTable
CREATE TABLE "gmail_import_run" (
    "id" SERIAL NOT NULL,
    "status" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "windowStart" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "cursorBefore" TEXT,
    "cursorAfter" TEXT,
    "counts" JSONB,
    "failureCategory" TEXT,
    "createdJobIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],

    CONSTRAINT "gmail_import_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gmail_import_run_startedAt_idx" ON "gmail_import_run"("startedAt");

-- CreateIndex
CREATE INDEX "gmail_import_run_status_idx" ON "gmail_import_run"("status");

