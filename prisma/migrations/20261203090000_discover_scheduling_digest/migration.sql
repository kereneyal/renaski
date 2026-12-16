-- AlterTable
ALTER TABLE "notice" ADD COLUMN "discoverDigestId" INTEGER;

-- CreateTable
CREATE TABLE "discover_schedule" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "frequency" TEXT NOT NULL DEFAULT 'daily',
    "weekdays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    "runHour" INTEGER NOT NULL DEFAULT 9,
    "runMinute" INTEGER NOT NULL DEFAULT 0,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "quietStartHour" INTEGER,
    "quietEndHour" INTEGER,
    "missedPolicy" TEXT NOT NULL DEFAULT 'skip_to_next',
    "lastScheduledSlot" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastDigestBoundary" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discover_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discover_digest" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "runId" INTEGER,
    "slotKey" TEXT NOT NULL,
    "boundaryFrom" TIMESTAMP(3),
    "boundaryTo" TIMESTAMP(3) NOT NULL,
    "newCount" INTEGER NOT NULL DEFAULT 0,
    "strongGoodCount" INTEGER NOT NULL DEFAULT 0,
    "deepEvalCount" INTEGER NOT NULL DEFAULT 0,
    "failedSourcesCount" INTEGER NOT NULL DEFAULT 0,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discover_digest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discover_schedule_profileId_key" ON "discover_schedule"("profileId");

-- CreateIndex
CREATE INDEX "discover_schedule_enabled_paused_idx" ON "discover_schedule"("enabled", "paused");

-- CreateIndex
CREATE UNIQUE INDEX "discover_digest_profileId_slotKey_key" ON "discover_digest"("profileId", "slotKey");

-- CreateIndex
CREATE INDEX "discover_digest_profileId_createdAt_idx" ON "discover_digest"("profileId", "createdAt");

-- CreateIndex
CREATE INDEX "notice_discoverDigestId_idx" ON "notice"("discoverDigestId");

-- AddForeignKey
ALTER TABLE "notice" ADD CONSTRAINT "notice_discoverDigestId_fkey" FOREIGN KEY ("discoverDigestId") REFERENCES "discover_digest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discover_schedule" ADD CONSTRAINT "discover_schedule_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "discover_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discover_digest" ADD CONSTRAINT "discover_digest_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "discover_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
