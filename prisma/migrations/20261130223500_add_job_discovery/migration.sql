-- ADR 1065: Candidate-facing Job Discovery (Foundation + MVP). Additive only.
ALTER TABLE "app_settings" ADD COLUMN "discoverComeetEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "discover_profile" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "seedRole" TEXT,
    "careerSourceId" INTEGER,
    "includedTitles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludedTerms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "titlesApproved" BOOLEAN NOT NULL DEFAULT false,
    "titlesApprovedAt" TIMESTAMP(3),
    "countries" TEXT[] DEFAULT ARRAY['IL']::TEXT[],
    "regions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "workplace" "Workplace"[] DEFAULT ARRAY[]::"Workplace"[],
    "seniority" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabledSources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discover_profile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "discover_listing" (
    "id" SERIAL NOT NULL,
    "canonicalUrl" TEXT NOT NULL,
    "canonicalUrlKey" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "employerName" TEXT NOT NULL,
    "employerKey" TEXT,
    "primaryLocation" TEXT NOT NULL,
    "rawLocation" TEXT NOT NULL,
    "normalizedLocation" TEXT NOT NULL,
    "city" TEXT,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "regions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "workplace" "Workplace" NOT NULL DEFAULT 'UNKNOWN',
    "locationConfidence" TEXT NOT NULL DEFAULT 'unknown',
    "department" TEXT,
    "normalizedDepartment" TEXT,
    "employmentType" TEXT,
    "seniority" TEXT,
    "descriptionText" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "descriptionSimhash" BIGINT,
    "postedAt" TIMESTAMP(3),
    "postedAtKnown" BOOLEAN NOT NULL DEFAULT false,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceUpdatedAt" TIMESTAMP(3),
    "lifecycle" TEXT NOT NULL DEFAULT 'active',
    "consecutiveMisses" INTEGER NOT NULL DEFAULT 0,
    "staleAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "candidateDupOfId" INTEGER,
    "savedJobId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discover_listing_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "discover_source_listing" (
    "id" SERIAL NOT NULL,
    "listingId" INTEGER NOT NULL,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "boardToken" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "applyUrl" TEXT,
    "rawLocation" TEXT NOT NULL,
    "primaryLocation" TEXT NOT NULL,
    "department" TEXT,
    "postedAt" TIMESTAMP(3),
    "postedAtKnown" BOOLEAN NOT NULL DEFAULT false,
    "sourceUpdatedAt" TIMESTAMP(3),
    "contentHash" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consecutiveMisses" INTEGER NOT NULL DEFAULT 0,
    "lifecycle" TEXT NOT NULL DEFAULT 'active',

    CONSTRAINT "discover_source_listing_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "discover_result" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "listingId" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'NEW',
    "dismissReason" TEXT,
    "matchedTitle" TEXT,
    "matchedLocation" TEXT,
    "firstMatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenAt" TIMESTAMP(3),
    "savedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),

    CONSTRAINT "discover_result_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "discover_run" (
    "id" SERIAL NOT NULL,
    "profileId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "sourcesQueried" INTEGER NOT NULL DEFAULT 0,
    "sourcesSucceeded" INTEGER NOT NULL DEFAULT 0,
    "sourcesFailed" INTEGER NOT NULL DEFAULT 0,
    "jobsFetched" INTEGER NOT NULL DEFAULT 0,
    "jobsMatched" INTEGER NOT NULL DEFAULT 0,
    "jobsNew" INTEGER NOT NULL DEFAULT 0,
    "jobsDeduped" INTEGER NOT NULL DEFAULT 0,
    "errorSummary" TEXT,

    CONSTRAINT "discover_run_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "discover_source_run" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "boardToken" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "jobsFetched" INTEGER NOT NULL DEFAULT 0,
    "jobsMatched" INTEGER NOT NULL DEFAULT 0,
    "errorKind" TEXT,
    "errorDetail" TEXT,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discover_source_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "discover_profile_active_idx" ON "discover_profile"("active");
CREATE INDEX "discover_profile_careerSourceId_idx" ON "discover_profile"("careerSourceId");

CREATE INDEX "discover_listing_canonicalUrlKey_idx" ON "discover_listing"("canonicalUrlKey");
CREATE INDEX "discover_listing_employerKey_normalizedTitle_idx" ON "discover_listing"("employerKey", "normalizedTitle");
CREATE INDEX "discover_listing_savedJobId_idx" ON "discover_listing"("savedJobId");
CREATE INDEX "discover_listing_candidateDupOfId_idx" ON "discover_listing"("candidateDupOfId");
CREATE INDEX "discover_listing_lifecycle_lastSeenAt_idx" ON "discover_listing"("lifecycle", "lastSeenAt");
CREATE INDEX "discover_listing_countries_idx" ON "discover_listing" USING GIN ("countries");

CREATE UNIQUE INDEX "discover_source_listing_companyId_externalId_key" ON "discover_source_listing"("companyId", "externalId");
CREATE INDEX "discover_source_listing_listingId_idx" ON "discover_source_listing"("listingId");

CREATE UNIQUE INDEX "discover_result_profileId_listingId_key" ON "discover_result"("profileId", "listingId");
CREATE INDEX "discover_result_profileId_state_lastMatchedAt_idx" ON "discover_result"("profileId", "state", "lastMatchedAt");
CREATE INDEX "discover_result_listingId_idx" ON "discover_result"("listingId");

CREATE INDEX "discover_run_profileId_startedAt_idx" ON "discover_run"("profileId", "startedAt");

CREATE INDEX "discover_source_run_runId_idx" ON "discover_source_run"("runId");
CREATE INDEX "discover_source_run_companyId_ranAt_idx" ON "discover_source_run"("companyId", "ranAt");

ALTER TABLE "discover_profile" ADD CONSTRAINT "discover_profile_careerSourceId_fkey" FOREIGN KEY ("careerSourceId") REFERENCES "career_source"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "discover_listing" ADD CONSTRAINT "discover_listing_candidateDupOfId_fkey" FOREIGN KEY ("candidateDupOfId") REFERENCES "discover_listing"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "discover_listing" ADD CONSTRAINT "discover_listing_savedJobId_fkey" FOREIGN KEY ("savedJobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "discover_source_listing" ADD CONSTRAINT "discover_source_listing_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "discover_listing"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discover_source_listing" ADD CONSTRAINT "discover_source_listing_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discover_result" ADD CONSTRAINT "discover_result_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "discover_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discover_result" ADD CONSTRAINT "discover_result_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "discover_listing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discover_run" ADD CONSTRAINT "discover_run_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "discover_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "discover_source_run" ADD CONSTRAINT "discover_source_run_runId_fkey" FOREIGN KEY ("runId") REFERENCES "discover_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "discover_source_run" ADD CONSTRAINT "discover_source_run_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
