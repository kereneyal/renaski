-- ADR 1034: the person's word on a pair duplicate review offered.
-- CreateTable
CREATE TABLE "duplicate_decision" (
    "id" SERIAL NOT NULL,
    "jobId" INTEGER NOT NULL,
    "otherJobId" INTEGER NOT NULL,
    "verdict" TEXT NOT NULL,
    "confidence" TEXT,
    "distance" INTEGER,
    "linkedJobId" INTEGER,
    "linkedTo" INTEGER,
    "previousLink" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "duplicate_decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "duplicate_decision_otherJobId_idx" ON "duplicate_decision"("otherJobId");

-- CreateIndex
CREATE UNIQUE INDEX "duplicate_decision_jobId_otherJobId_key" ON "duplicate_decision"("jobId", "otherJobId");

-- AddForeignKey
ALTER TABLE "duplicate_decision" ADD CONSTRAINT "duplicate_decision_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duplicate_decision" ADD CONSTRAINT "duplicate_decision_otherJobId_fkey" FOREIGN KEY ("otherJobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

