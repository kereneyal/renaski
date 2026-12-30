-- Universal Job Discovery (ADR 1083): each listing's occupation and the
-- requirements its own words state, read by code. Every column has a
-- default that means "not read yet" or "unknown", so existing rows stay
-- valid and nothing is invented for them; the discovery run fills rows
-- whose taxonomyVersion is NULL or older.
-- AlterTable
ALTER TABLE "discover_listing" ADD COLUMN "occupationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "occupationFamilies" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "occupationConfidence" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN "taxonomyVersion" INTEGER,
ADD COLUMN "experienceRequirement" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN "degreeRequirement" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN "employmentTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "requiredLicenses" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "requiredLanguages" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "discover_listing_occupationFamilies_idx" ON "discover_listing" USING GIN ("occupationFamilies");

-- CreateIndex
CREATE INDEX "discover_listing_taxonomyVersion_idx" ON "discover_listing"("taxonomyVersion");
