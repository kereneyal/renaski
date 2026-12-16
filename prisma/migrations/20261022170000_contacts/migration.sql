-- ADR 1015: contacts, interactions and outreach drafts (spec §6.10, §7.9).
-- CreateTable
CREATE TABLE "contact" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT,
    "companyName" TEXT,
    "employerKey" TEXT,
    "kind" TEXT NOT NULL,
    "strength" TEXT NOT NULL DEFAULT 'none',
    "email" TEXT,
    "phone" TEXT,
    "profileUrl" TEXT,
    "notes" TEXT,
    "doNotContact" BOOLEAN NOT NULL DEFAULT false,
    "doNotContactReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interaction" (
    "id" SERIAL NOT NULL,
    "contactId" INTEGER NOT NULL,
    "jobId" INTEGER,
    "at" DATE NOT NULL,
    "channel" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "draftId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "interaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outreach_draft" (
    "id" SERIAL NOT NULL,
    "contactId" INTEGER NOT NULL,
    "jobId" INTEGER,
    "purpose" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedHash" TEXT,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_draft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contact_employerKey_idx" ON "contact"("employerKey");

-- CreateIndex
CREATE INDEX "interaction_contactId_at_idx" ON "interaction"("contactId", "at");

-- CreateIndex
CREATE INDEX "interaction_jobId_idx" ON "interaction"("jobId");

-- CreateIndex
CREATE INDEX "outreach_draft_contactId_idx" ON "outreach_draft"("contactId");

-- CreateIndex
CREATE INDEX "outreach_draft_jobId_idx" ON "outreach_draft"("jobId");

-- AddForeignKey
ALTER TABLE "interaction" ADD CONSTRAINT "interaction_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interaction" ADD CONSTRAINT "interaction_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outreach_draft" ADD CONSTRAINT "outreach_draft_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outreach_draft" ADD CONSTRAINT "outreach_draft_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

