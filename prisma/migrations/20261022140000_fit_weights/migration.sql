-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "fitWeights" JSONB;

-- AlterTable
ALTER TABLE "job_score" ADD COLUMN     "breakdown" JSONB;
