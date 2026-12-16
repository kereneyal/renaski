-- ADR 1038: Gmail's non-secret query and safety bounds. Tokens live only in
-- the operating system secret store, not in this database.
ALTER TABLE "app_settings" ADD COLUMN "gmailScan" JSONB;
