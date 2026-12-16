-- Controlled migration of Monday.com from decommissioned GREENHOUSE:mondaydotcom
-- to active ASHBY:monday.com.
-- Idempotent: preserves historical Company, DiscoverListing, DiscoverSourceListing,
-- DiscoverResult, and Job rows without deleting or rewriting historical provenance.
--
-- Narrow eligibility predicate:
-- 1. Existing GREENHOUSE:mondaydotcom row (starter_pack or legacy), OR
-- 2. Existing ASHBY:monday.com row not manually overridden (manualOverride = false), OR
-- 3. Existing IL installation: >= 5 active vendor boards (where
--    ensureMarketBoardsForProfile() returns early) AND an explicit IL DiscoverProfile
--    ('IL' = ANY(discover_profile.countries)).
-- Fresh databases (< 5 vendor boards), non-IL profiles, and unrelated starter packs
-- without an IL profile are left untouched.

INSERT INTO "company" ("name", "atsType", "atsToken", "active", "sourceOrigin", "catalogKey")
SELECT
  'monday.com',
  'ASHBY'::"AtsType",
  'monday.com',
  true,
  'starter_pack',
  'ASHBY:monday.com'
WHERE (
  EXISTS (
    SELECT 1
    FROM "company"
    WHERE "atsType" = 'GREENHOUSE'::"AtsType"
      AND "atsToken" = 'mondaydotcom'
      AND "sourceOrigin" IN ('starter_pack', 'legacy')
  )
  OR EXISTS (
    SELECT 1
    FROM "company"
    WHERE "atsType" = 'ASHBY'::"AtsType"
      AND "atsToken" = 'monday.com'
      AND "manualOverride" = false
  )
  OR (
    (
      SELECT COUNT(*)
      FROM "company"
      WHERE "active" = true
        AND "atsType" IN (
          'GREENHOUSE'::"AtsType",
          'LEVER'::"AtsType",
          'ASHBY'::"AtsType",
          'SMARTRECRUITERS'::"AtsType",
          'RECRUITEE'::"AtsType",
          'WORKABLE'::"AtsType"
        )
    ) >= 5
    AND EXISTS (
      SELECT 1
      FROM "discover_profile"
      WHERE 'IL' = ANY("countries")
    )
  )
)
ON CONFLICT ("atsType", "atsToken") DO UPDATE
SET
  "active" = CASE
    WHEN "company"."manualOverride" THEN "company"."active"
    ELSE true
  END,
  "catalogKey" = COALESCE("company"."catalogKey", 'ASHBY:monday.com');

UPDATE "company"
SET "active" = false
WHERE "atsType" = 'GREENHOUSE'::"AtsType"
  AND "atsToken" = 'mondaydotcom'
  AND "sourceOrigin" IN ('starter_pack', 'legacy')
  AND "active" = true;
