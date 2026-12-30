-- ADR 1083: a Discover profile may name occupations and what the seeker brings.
-- Every column is empty or NULL by default, so a profile stored before keeps
-- the title-based behaviour of ADR 1065 exactly.
ALTER TABLE "discover_profile"
  ADD COLUMN "occupationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "experienceYears" INTEGER,
  ADD COLUMN "hasDegree" BOOLEAN,
  ADD COLUMN "licenses" TEXT[] DEFAULT ARRAY[]::TEXT[];
