-- CreateTable
CREATE TABLE "service_feedback" (
    "id" SERIAL NOT NULL,
    "artifactType" TEXT NOT NULL,
    "artifactRefId" INTEGER,
    "rating" INTEGER,
    "reasonCode" TEXT,
    "note" TEXT,
    "providerFamily" TEXT,
    "promptVersion" TEXT,
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_feedback_artifactType_createdAt_idx" ON "service_feedback"("artifactType", "createdAt");
