-- ADR 1013: the approved-answers library (spec §7.8).
-- CreateTable
CREATE TABLE "answer" (
    "id" SERIAL NOT NULL,
    "question" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "text" TEXT NOT NULL,
    "claimIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedHash" TEXT,
    "approvedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "answer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "answer_version" (
    "id" SERIAL NOT NULL,
    "answerId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_version_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "answer_status_topic_idx" ON "answer"("status", "topic");

-- CreateIndex
CREATE UNIQUE INDEX "answer_version_answerId_version_key" ON "answer_version"("answerId", "version");

-- AddForeignKey
ALTER TABLE "answer_version" ADD CONSTRAINT "answer_version_answerId_fkey" FOREIGN KEY ("answerId") REFERENCES "answer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
