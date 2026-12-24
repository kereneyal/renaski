-- The first name Today's greeting uses, typed by the person on Settings →
-- General. Additive: NULL for every install, which keeps today's behaviour
-- (the name read off the resume, or a greeting without a name).
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "preferredName" TEXT;
