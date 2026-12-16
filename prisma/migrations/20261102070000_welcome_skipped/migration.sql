-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "welcomeSkipped" TEXT[] DEFAULT ARRAY[]::TEXT[];
