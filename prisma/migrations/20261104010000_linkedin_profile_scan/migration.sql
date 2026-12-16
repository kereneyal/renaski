-- CreateTable
CREATE TABLE "linkedin_scan" (
    "id" SERIAL NOT NULL,
    "version" INTEGER NOT NULL,
    "filename" TEXT,
    "fileHash" TEXT NOT NULL,
    "rawText" TEXT NOT NULL,
    "parsed" JSONB NOT NULL DEFAULT '{}',
    "totalScore" INTEGER NOT NULL,
    "dimensions" JSONB NOT NULL DEFAULT '{}',
    "issues" JSONB NOT NULL DEFAULT '[]',
    "issuesCount" INTEGER NOT NULL DEFAULT 0,
    "draftHeadline" TEXT,
    "draftAbout" TEXT,
    "draftModel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "linkedin_scan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "linkedin_scan_createdAt_idx" ON "linkedin_scan"("createdAt");

