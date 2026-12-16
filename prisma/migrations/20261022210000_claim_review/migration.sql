-- ADR 1019: the independent claim review.
-- CreateTable
CREATE TABLE "claim_review" (
    "id" SERIAL NOT NULL,
    "coverLetterId" INTEGER,
    "reviewedHash" TEXT NOT NULL,
    "findings" JSONB NOT NULL,
    "needsLook" INTEGER NOT NULL,
    "dropped" INTEGER NOT NULL DEFAULT 0,
    "claimsGiven" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "claim_review_coverLetterId_createdAt_idx" ON "claim_review"("coverLetterId", "createdAt");

-- AddForeignKey
ALTER TABLE "claim_review" ADD CONSTRAINT "claim_review_coverLetterId_fkey" FOREIGN KEY ("coverLetterId") REFERENCES "cover_letter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

