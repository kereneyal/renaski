-- Additive, nullable P1a deterministic Fit scoring fields on discover_result.
-- Safe for existing rows (no backfill required); rollback drops the six columns.

ALTER TABLE "discover_result"
  ADD COLUMN "fitScore" INTEGER,
  ADD COLUMN "fitBand" TEXT,
  ADD COLUMN "fitConfidence" TEXT,
  ADD COLUMN "fitBreakdown" JSONB,
  ADD COLUMN "fitFingerprint" TEXT,
  ADD COLUMN "fitComputedAt" TIMESTAMP(3);
