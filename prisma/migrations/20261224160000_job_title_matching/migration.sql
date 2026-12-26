-- Job title catalog and matching modes. Additive: every existing search reads
-- "flexible", which is what its title gate already did, and picks nothing.
ALTER TABLE "profile" ADD COLUMN "titleMatching" TEXT NOT NULL DEFAULT 'flexible',
ADD COLUMN "titleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "titleVariationsOff" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "titleVariationsOn" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "titleVariationsExtra" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "titleCatalogVersion" INTEGER NOT NULL DEFAULT 0;
