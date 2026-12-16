-- ADR 1008: the salary floor as the person wrote it, and the deal breakers.
ALTER TABLE "profile" ADD COLUMN "minSalaryAmount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "minSalaryCurrency" TEXT NOT NULL DEFAULT 'USD',
ADD COLUMN "minSalaryPeriod" TEXT NOT NULL DEFAULT 'year',
ADD COLUMN "dealBreakers" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Every floor stored so far was typed in USD a year.
UPDATE "profile" SET "minSalaryAmount" = "minSalaryUsd";
