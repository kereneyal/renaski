-- CreateTable
CREATE TABLE "gmail_import_preview" (
    "id" SERIAL NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "parserVersion" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "summary" TEXT NOT NULL,

    CONSTRAINT "gmail_import_preview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gmail_import_preview_createdAt_idx" ON "gmail_import_preview"("createdAt");
