-- AlterTable
ALTER TABLE "app_settings" ADD COLUMN     "compSync" JSONB;

-- CreateTable
CREATE TABLE "comp_benchmark" (
    "id" SERIAL NOT NULL,
    "employerKey" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "roleTitle" TEXT NOT NULL,
    "level" TEXT,
    "location" TEXT,
    "yearsExperience" DOUBLE PRECISION,
    "yearsAtCompany" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "baseSalary" INTEGER NOT NULL,
    "stockAnnual" INTEGER NOT NULL DEFAULT 0,
    "bonusAnnual" INTEGER NOT NULL DEFAULT 0,
    "totalComp" INTEGER NOT NULL,
    "totalCompUsd" INTEGER,
    "source" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "dedupKey" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comp_benchmark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "comp_benchmark_dedupKey_key" ON "comp_benchmark"("dedupKey");

-- CreateIndex
CREATE INDEX "comp_benchmark_employerKey_idx" ON "comp_benchmark"("employerKey");

-- CreateIndex
CREATE INDEX "comp_benchmark_source_idx" ON "comp_benchmark"("source");

