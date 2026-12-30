-- The change watch compares a careers page line by line (2026-12-29): the
-- lines of the version last reported, as short hashes, and a pending change's
-- own lines and the few it added, so the notice can say what changed. NULL on
-- every row until its next read, which takes a baseline and sends nothing.
-- AlterTable
ALTER TABLE "company" ADD COLUMN "contentWatch" JSONB;
