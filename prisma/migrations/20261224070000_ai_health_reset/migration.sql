-- When each AI engine's credential or address last changed, so the health
-- read off the ai_call ledger leaves out what was seen before. Additive: NULL
-- for every install, which keeps every observation as it is.
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "aiHealthResetAt" JSONB;
