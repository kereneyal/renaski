-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "speakappRefreshedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "speakapp_recording" (
    "id" SERIAL NOT NULL,
    "recordingRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'new',
    "confirmedRoundId" INTEGER,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stateChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "speakapp_recording_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "speakapp_recording_recordingRef_key" ON "speakapp_recording"("recordingRef");

-- CreateIndex
CREATE INDEX "speakapp_recording_state_idx" ON "speakapp_recording"("state");

-- CreateIndex
CREATE INDEX "speakapp_recording_confirmedRoundId_idx" ON "speakapp_recording"("confirmedRoundId");

-- AddForeignKey
ALTER TABLE "speakapp_recording" ADD CONSTRAINT "speakapp_recording_confirmedRoundId_fkey" FOREIGN KEY ("confirmedRoundId") REFERENCES "interview_round"("id") ON DELETE SET NULL ON UPDATE CASCADE;

