-- ADR 1041 gaps 2 and 3: Gmail review results kept between restarts, and a
-- message-id hash that stops a repeated scan adding the same mail twice.
-- Additive only. Metadata only: no subject, sender, body or Gmail id.
CREATE TABLE "gmail_review_item" (
    "id" SERIAL NOT NULL,
    "msgKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3),
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenAt" TIMESTAMP(3),

    CONSTRAINT "gmail_review_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gmail_review_item_msgKey_key" ON "gmail_review_item"("msgKey");

-- CreateIndex
CREATE INDEX "gmail_review_item_scannedAt_idx" ON "gmail_review_item"("scannedAt");
