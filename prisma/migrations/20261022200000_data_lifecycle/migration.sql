-- ADR 1018: how long the activity log and dismissed postings stay.
ALTER TABLE "app_settings" ADD COLUMN     "activityRetentionDays" INTEGER,
ADD COLUMN     "dismissedRetentionDays" INTEGER NOT NULL DEFAULT 30;
