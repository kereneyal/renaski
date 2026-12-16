-- ADR 1060 phase 2: the adaptive engine's settings, off while NULL. Additive only.
ALTER TABLE "app_settings" ADD COLUMN "adaptiveAi" JSONB;
