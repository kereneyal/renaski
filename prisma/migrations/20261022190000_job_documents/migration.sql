-- ADR 1017: the documents kept for a job (spec §6.8).
-- CreateTable
CREATE TABLE "job_document" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "sourceRef" TEXT,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sha256" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "claimIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "gateVerdict" TEXT NOT NULL,
    "gateNotes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedHash" TEXT,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "sentTo" TEXT,
    "sentChannel" TEXT,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_document_jobId_idx" ON "job_document"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "job_document_jobId_kind_version_key" ON "job_document"("jobId", "kind", "version");

-- AddForeignKey
ALTER TABLE "job_document" ADD CONSTRAINT "job_document_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

