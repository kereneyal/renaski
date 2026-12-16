-- ADR 1037: the companies the person is aiming at, kept on this machine.
-- CreateTable
CREATE TABLE "target_company" (
    "id" SERIAL NOT NULL,
    "employerKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "interest" TEXT NOT NULL DEFAULT 'interested',
    "sector" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "target_company_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "target_company_employerKey_key" ON "target_company"("employerKey");
