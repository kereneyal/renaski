-- ADR 1033: a follow-up's priority and the contact it is about.
-- AlterTable
ALTER TABLE "task" ADD COLUMN     "contactId" INTEGER,
ADD COLUMN     "priority" TEXT NOT NULL DEFAULT 'normal';

-- CreateIndex
CREATE INDEX "task_contactId_idx" ON "task"("contactId");

-- AddForeignKey
ALTER TABLE "task" ADD CONSTRAINT "task_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

