-- CreateTable
CREATE TABLE "discover_profile_suggestion" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "suggestionKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "confidence" TEXT NOT NULL,
    "expectedEffect" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "previousSnapshot" JSONB,
    "decidedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discover_profile_suggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discover_profile_suggestion_profileId_suggestionKey_key" ON "discover_profile_suggestion"("profileId", "suggestionKey");

-- CreateIndex
CREATE INDEX "discover_profile_suggestion_profileId_status_createdAt_idx" ON "discover_profile_suggestion"("profileId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "discover_profile_suggestion_profileId_createdAt_idx" ON "discover_profile_suggestion"("profileId", "createdAt");

-- AddForeignKey
ALTER TABLE "discover_profile_suggestion" ADD CONSTRAINT "discover_profile_suggestion_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "discover_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
