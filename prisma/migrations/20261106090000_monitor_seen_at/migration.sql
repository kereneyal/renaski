-- ADR 1055 stage 3: "since your last visit" on Company monitoring. Additive, nullable.
ALTER TABLE "app_settings" ADD COLUMN "monitorSeenAt" TIMESTAMP(3);
