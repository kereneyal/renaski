-- "Prepare it anyway" on an application pack: the person asked for the pack
-- below the recommended ceiling floor. Additive: false for every stored row,
-- which keeps each pack as it was prepared.
-- AlterTable
ALTER TABLE "application_pack" ADD COLUMN     "ceilingWaived" BOOLEAN NOT NULL DEFAULT false;
