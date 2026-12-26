-- ADR 1076: a person's corrections to a stored posting (jobs/manual-edits.ts).
-- Nullable, no default, no backfill: every existing row reads as uncorrected.
ALTER TABLE "job" ADD COLUMN "manualEdits" JSONB;
