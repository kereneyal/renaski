-- CreateTable
CREATE TABLE "gmail_import_ack" (
    "id" SERIAL NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gmail_import_ack_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gmail_import_ack_fingerprint_idx" ON "gmail_import_ack"("fingerprint");
