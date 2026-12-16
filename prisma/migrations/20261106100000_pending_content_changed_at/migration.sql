-- Existing pending rows deliberately remain NULL: their observation time is unknown.
ALTER TABLE "company" ADD COLUMN "pendingContentChangedAt" TIMESTAMP(3);
