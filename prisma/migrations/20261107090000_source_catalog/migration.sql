-- ADR 1056: where a source came from, and who may switch it. Adds columns and
-- changes no row's `active`, no job and no history.
ALTER TABLE "company"
  ADD COLUMN "catalogKey" TEXT,
  ADD COLUMN "sourceOrigin" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "locationManaged" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "manualOverride" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false;

-- Every row that exists today is of unknown origin, and unknown is the
-- person's. New rows default to `manual`: a write path nobody updated can only
-- err on the side of keeping a source. The boot classifies what type and token
-- prove (source-catalog/reconcile.ts:planBackfill).
UPDATE "company" SET "sourceOrigin" = 'legacy';

ALTER TABLE "app_settings"
  ADD COLUMN "sourceRollout" TEXT NOT NULL DEFAULT 'ui',
  ADD COLUMN "sourceDeclined" TEXT[] DEFAULT ARRAY[]::TEXT[];
