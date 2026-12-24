import { prisma } from '../db';
import type { DiscoverProfile } from '../generated/prisma/client';
import { logger } from '../logger';
import { getGmailScanConfig } from '../settings';
import { parseJsonStringArray, parseMetricStrings } from '../discover/fit-service';
import type { FitCareerItemInput, FitProfileInput } from '../discover/fit';
import { getGmailClientSecret, getGmailCredential, type GmailCredential } from './gmail-connection';
import { refreshGmailAccessToken } from './gmail-token';
import { GMAIL_AUTO_IMPORT_ENABLED, scheduledSkipReason, type GmailImportSettings } from './gmail-import-policy';
import { readImportSettings } from './gmail-import-store';
import type { RelevanceContext } from './gmail-import-plan';
import { runImport, type RunDeps, type RunOutcome } from './gmail-import-run';

/*
 * Production wiring of the import: the existing Gmail credential, client secret,
 * token refresh, saved query and the single active discover profile, handed to
 * the run as RunDeps. Every dependency is injectable so tests use fakes; nothing
 * here runs at import time. Each refusal happens before a run row is created, so
 * a missing credential, profile or token never moves the cursor. The consent and
 * the allowlist are checked first of all: without them nothing below is touched.
 */

export type WiringRefusal = 'no-consent' | 'no-allowlist' | 'not-connected' | 'no-client-secret' | 'no-profile' | 'authorization';

export interface WiringLoaders {
  /** Read first: a missing consent or an empty allowlist refuses before any credential, token or query is read. */
  settings: () => Promise<GmailImportSettings>;
  credential: () => Promise<GmailCredential | null>;
  clientSecret: () => Promise<string | null>;
  accessToken: (credential: GmailCredential, clientSecret: string) => Promise<string>;
  query: () => Promise<string>;
  /** One context per active profile. A refusal means there is no active profile at all. */
  profiles: () => Promise<{ ok: true; contexts: RelevanceContext[] } | { ok: false; reason: 'no-profile' }>;
}

/** The import's RunDeps, or the reason it cannot run. Checked in this order: consent, connection, client secret, profiles, token. */
export async function wireRunDeps(
  input: { now: Date; flag?: boolean },
  loaders: WiringLoaders = defaultLoaders,
): Promise<{ ok: true; deps: RunDeps } | { ok: false; reason: WiringRefusal }> {
  const skip = scheduledSkipReason(await loaders.settings());
  if (skip) return { ok: false, reason: skip === 'no-consent' ? 'no-consent' : 'no-allowlist' };
  const credential = await loaders.credential();
  if (!credential) return { ok: false, reason: 'not-connected' };
  const clientSecret = await loaders.clientSecret();
  if (!clientSecret) return { ok: false, reason: 'no-client-secret' };
  const profiles = await loaders.profiles();
  if (!profiles.ok) return { ok: false, reason: profiles.reason };
  let accessToken: string;
  try {
    accessToken = await loaders.accessToken(credential, clientSecret);
  } catch {
    // The token error is not logged: it can carry the credential.
    logger.warn({ category: 'authorization' }, 'gmail import: token not available; nothing run');
    return { ok: false, reason: 'authorization' };
  }
  return {
    ok: true,
    deps: {
      accessToken,
      query: await loaders.query(),
      connected: true,
      flag: input.flag ?? GMAIL_AUTO_IMPORT_ENABLED,
      judgeContexts: profiles.contexts,
      now: input.now,
    },
  };
}

/** One import run with the production wiring. A refusal returns before any run row or cursor change. */
export async function runImportWithWiring(input: { now: Date; flag?: boolean }, loaders: WiringLoaders = defaultLoaders): Promise<RunOutcome | { ok: false; reason: WiringRefusal }> {
  const wired = await wireRunDeps(input, loaders);
  if (!wired.ok) return wired;
  return runImport(wired.deps);
}

/** Every active discovery profile, one context each. Several are normal: each posting is judged on the profile it fits best. */
async function loadActiveProfiles(): Promise<{ ok: true; contexts: RelevanceContext[] } | { ok: false; reason: 'no-profile' }> {
  const rows = await prisma.discoverProfile.findMany({ where: { active: true }, orderBy: { id: 'asc' } });
  if (rows.length === 0) return { ok: false, reason: 'no-profile' };
  const contexts: RelevanceContext[] = [];
  for (const profile of rows) contexts.push(await contextFor(profile));
  return { ok: true, contexts };
}

async function contextFor(profile: DiscoverProfile): Promise<RelevanceContext> {
  const careerRows = profile.careerSourceId != null ? await prisma.careerItem.findMany({ where: { sourceId: profile.careerSourceId }, orderBy: { id: 'asc' } }) : [];
  const profileInput: FitProfileInput = {
    id: profile.id,
    countries: profile.countries,
    regions: profile.regions,
    cities: profile.cities,
    workplace: profile.workplace,
    includedTitles: profile.includedTitles,
    excludedTerms: profile.excludedTerms,
    seniority: profile.seniority,
    careerSourceId: profile.careerSourceId,
  };
  const careerItems: FitCareerItemInput[] = careerRows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    evidenceLevel: row.evidenceLevel,
    employer: row.employer,
    role: row.role,
    skills: parseJsonStringArray(row.skills),
    metrics: parseMetricStrings(row.metrics),
    text: row.text,
  }));
  // Claims are not part of the judgement in this version: the fit is computed on the career items only,
  // which can only lower the number of strong matches. Adding claims is a separate, reviewed change.
  return { profile: profileInput, careerItems, claims: [] };
}

const defaultLoaders: WiringLoaders = {
  settings: async () => (await readImportSettings()).settings,
  credential: getGmailCredential,
  clientSecret: getGmailClientSecret,
  accessToken: (credential, clientSecret) => refreshGmailAccessToken(credential.clientId, clientSecret, credential.refreshToken),
  query: async () => (await getGmailScanConfig()).query.trim(),
  profiles: loadActiveProfiles,
};
