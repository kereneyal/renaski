-- ADR 1039: the person's own canonical career source and its structured items.
-- CreateTable
CREATE TABLE "career_source" (
    "id" SERIAL NOT NULL,
    "version" INTEGER NOT NULL,
    "filename" TEXT,
    "rawText" TEXT NOT NULL,
    "readiness" TEXT NOT NULL DEFAULT 'draft',
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "career_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "career_item" (
    "id" SERIAL NOT NULL,
    "sourceId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "evidenceLevel" TEXT NOT NULL,
    "employer" TEXT,
    "role" TEXT,
    "startDate" TEXT,
    "endDate" TEXT,
    "metrics" TEXT NOT NULL DEFAULT '[]',
    "skills" TEXT NOT NULL DEFAULT '[]',
    "context" TEXT,
    "sourceQuote" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "career_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "career_item_sourceId_idx" ON "career_item"("sourceId");

-- CreateIndex
CREATE INDEX "career_item_status_idx" ON "career_item"("status");

-- AddForeignKey
ALTER TABLE "career_item" ADD CONSTRAINT "career_item_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "career_source"("id") ON DELETE CASCADE ON UPDATE CASCADE;
