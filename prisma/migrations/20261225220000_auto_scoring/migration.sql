-- Automatic AI scoring is its own switch (owner decision 2026-12-25, ADR 1079):
-- off on a new install, so turning on automatic search or connecting an AI
-- engine does not by itself spend money on AI.
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN "autoScoring" BOOLEAN NOT NULL DEFAULT false;

-- An install that has finished setup scored automatically until now whenever
-- search ran and an engine was set up: it keeps that behaviour. A new install
-- (no row yet, or setup not finished) starts with it off.
UPDATE "app_settings" SET "autoScoring" = true WHERE "setupCompletedAt" IS NOT NULL;
