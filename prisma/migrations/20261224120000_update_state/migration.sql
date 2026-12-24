-- About & Updates: the update check's interval and its last answer (which
-- source it asked, when, what came back). Additive and nullable: every stored
-- row reads as "never checked".
-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "updateState" JSONB;
