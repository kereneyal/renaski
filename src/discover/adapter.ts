/*
 * Source-neutral JobSourceAdapter contract and approved ATS implementations
 * for Job Discovery (ADR 1065).
 *
 * Supported providers:
 * - Primary focus: GREENHOUSE, LEVER, ASHBY, SMARTRECRUITERS, RECRUITEE
 * - Additional approved public ATS vendors in Renaski: WORKABLE, BREEZY,
 *   BAMBOOHR, PINPOINT, RIPPLING, PERSONIO, TEAMTAILOR
 * - Conditional feature-flagged provider: COMEET (disabled by default via
 *   `AppSettings.discoverComeetEnabled = false`)
 *
 * Key discovery enhancements over basic Job ingestion:
 * 1. Preserves `primaryLocation` vs `secondaryLocations` for Greenhouse (`location.name`
 *    vs `offices[]`), Lever (`categories.location` vs `categories.allLocations`, plus
 *    `lists[]` and `additional` sections in description), Ashby (`location` vs
 *    `secondaryLocations[]`), and Recruitee (`location` + `country_code`).
 * 2. SmartRecruiters paginates up to 400 rows (100 per page) and evaluates the caller's
 *    `shouldFetchDetail` pre-filter (title + primary location) BEFORE fetching
 *    `/postings/{id}` detail pages, eliminating N+1 detail fetches on unmatched roles.
 * 3. Strict Zod validation on all JSON payloads so schema drift throws and is classified
 *    as `bad_payload` rather than silently returning 0 jobs.
 */

import { z } from 'zod';
import type { AtsType } from '../generated/prisma/client';
import { findCountry, isCountryCode } from '../countries';
import { fetchWithRetry, sleep, stripHtml } from '../http';
import { conditionalHeaders, rememberResponse } from '../fetchers/conditional';
import { safeDate } from '../fetchers/dates';
import { fetchOne } from '../fetchers/index';
import { workplaceFromText, type WorkplaceCode } from '../location';
import {
  fetchComeetDiscovery,
  isComeetAllowed,
  parseComeetBoardToken,
  type ComeetFetchOptions,
} from './comeet';
import type { DiscoveredJobCandidate } from './normalize';

export interface DiscoveryBoardTarget {
  companyId: number;
  companyName: string;
  atsType: AtsType;
  atsToken: string;
  /** Optional explicit provider override ('COMEET' when stored on a CareerPage/Company row with uid::token). */
  provider?: string;
}

export interface DiscoveryAdapterContext extends ComeetFetchOptions {
  /**
   * Optional deterministic pre-filter evaluated on lightweight list metadata
   * (title + primary location) before making per-job detail requests (SmartRecruiters).
   */
  shouldFetchDetail?: (preview: {
    title: string;
    primaryLocation: string;
    structuredCountries: readonly string[];
    workplace: WorkplaceCode;
  }) => boolean;
}

export interface DiscoveryAdapterResult {
  provider: string;
  boardToken: string;
  candidates: DiscoveredJobCandidate[];
  listedInFull: boolean;
  rawFetchedCount: number;
}

export interface JobSourceAdapter {
  readonly provider: string;
  supports(target: DiscoveryBoardTarget, ctx: DiscoveryAdapterContext): boolean;
  fetchCandidates(
    target: DiscoveryBoardTarget,
    ctx: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult>;
}

// --- 1. Greenhouse Discovery Adapter ---

const GhLocationSchema = z
  .object({ name: z.string().nullable().optional() })
  .nullable()
  .optional();

const GhOfficeSchema = z
  .object({
    name: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
  })
  .passthrough();

const GhJobSchema = z
  .object({
    id: z.number(),
    title: z.string(),
    location: GhLocationSchema,
    content: z.string().nullable().optional(),
    absolute_url: z.string(),
    updated_at: z.string().nullable().optional(),
    departments: z
      .array(z.object({ name: z.string() }).passthrough())
      .optional()
      .default([]),
    offices: z.array(GhOfficeSchema).optional().default([]),
  })
  .passthrough();

const GhResponseSchema = z.object({
  jobs: z.array(GhJobSchema),
  meta: z.object({ total: z.number() }).optional(),
});

export const greenhouseDiscoveryAdapter: JobSourceAdapter = {
  provider: 'GREENHOUSE',
  supports: (t) => t.atsType === 'GREENHOUSE',
  async fetchCandidates(target) {
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.atsToken)}/jobs?content=true`;
    const resp = await fetchWithRetry(url, {
      init: { headers: conditionalHeaders(target.companyId, url) },
    });
    const raw: unknown = await resp.json();
    const parsed = GhResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Greenhouse schema invalid for "${target.atsToken}": ${parsed.error.message}`);
    }

    const candidates: DiscoveredJobCandidate[] = parsed.data.jobs.map((j) => {
      const officeLocs = j.offices
        .map((o) => (o.location ?? o.name ?? '').trim())
        .filter((s) => s.length > 0);
      const topLoc = (j.location?.name ?? '').trim();
      const primaryLocation = topLoc || officeLocs[0] || '';
      const secondaryLocations = topLoc
        ? officeLocs.filter((o) => o !== topLoc)
        : officeLocs.slice(1);
      const rawLocation = [primaryLocation, ...secondaryLocations].filter(Boolean).join('; ');
      const department = j.departments.map((d) => d.name.trim()).filter(Boolean).join(', ') || null;

      let postedAt: Date | null = null;
      let postedAtKnown = false;
      if (j.updated_at) {
        const d = new Date(j.updated_at);
        if (!Number.isNaN(d.getTime())) {
          postedAt = d;
          postedAtKnown = true;
        }
      }

      return {
        companyId: target.companyId,
        companyName: target.companyName,
        atsType: 'GREENHOUSE',
        boardToken: target.atsToken,
        externalId: String(j.id),
        title: j.title,
        primaryLocation,
        secondaryLocations,
        rawLocation,
        department,
        descriptionHtmlOrText: j.content ?? '',
        url: j.absolute_url,
        applyUrl: j.absolute_url,
        postedAt,
        postedAtKnown,
        sourceUpdatedAt: postedAt,
      };
    });

    const listedInFull =
      parsed.data.meta === undefined || parsed.data.meta.total === candidates.length;
    rememberResponse(target.companyId, url, resp, candidates.length);
    return {
      provider: 'GREENHOUSE',
      boardToken: target.atsToken,
      candidates,
      listedInFull,
      rawFetchedCount: parsed.data.jobs.length,
    };
  },
};

// --- 2. Lever Discovery Adapter ---

const LeverListSectionSchema = z
  .object({
    text: z.string().nullable().optional(),
    content: z.string().nullable().optional(),
  })
  .passthrough();

const LeverPostingSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    categories: z
      .object({
        commitment: z.string().nullable().optional(),
        department: z.string().nullable().optional(),
        location: z.string().nullable().optional(),
        team: z.string().nullable().optional(),
        allLocations: z.array(z.string()).optional().default([]),
      })
      .optional(),
    description: z.string().nullable().optional(),
    descriptionPlain: z.string().nullable().optional(),
    lists: z.array(LeverListSectionSchema).optional().default([]),
    additional: z.string().nullable().optional(),
    additionalPlain: z.string().nullable().optional(),
    hostedUrl: z.string(),
    applyUrl: z.string().nullable().optional(),
    createdAt: z.number().nullable().optional(),
    workplaceType: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
  })
  .passthrough();

const LeverResponseSchema = z.array(LeverPostingSchema);

export const leverDiscoveryAdapter: JobSourceAdapter = {
  provider: 'LEVER',
  supports: (t) => t.atsType === 'LEVER',
  async fetchCandidates(target) {
    const url = `https://api.lever.co/v0/postings/${encodeURIComponent(target.atsToken)}?mode=json`;
    const resp = await fetchWithRetry(url, {
      init: { headers: conditionalHeaders(target.companyId, url) },
    });
    const raw: unknown = await resp.json();
    const parsed = LeverResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Lever schema invalid for "${target.atsToken}": ${parsed.error.message}`);
    }

    const candidates: DiscoveredJobCandidate[] = parsed.data.map((p) => {
      const allLocs = (p.categories?.allLocations ?? []).map((l) => l.trim()).filter(Boolean);
      const catLoc = (p.categories?.location ?? '').trim();
      const primaryLocation = catLoc || allLocs[0] || '';
      const secondaryLocations = catLoc
        ? allLocs.filter((l) => l !== catLoc)
        : allLocs.slice(1);
      const wpSuffix = p.workplaceType ? ` (${p.workplaceType})` : '';
      const rawLocation = `${[primaryLocation, ...secondaryLocations].filter(Boolean).join('; ')}${wpSuffix}`.trim();

      const listBlocks = p.lists
        .map((l) => [l.text, l.content ? stripHtml(l.content) : ''].filter(Boolean).join('\n'))
        .filter(Boolean);
      const bodyParts = [
        p.descriptionPlain || (p.description ? stripHtml(p.description) : ''),
        ...listBlocks,
        p.additionalPlain || (p.additional ? stripHtml(p.additional) : ''),
      ].filter(Boolean);

      const hasCreatedAt = typeof p.createdAt === 'number' && p.createdAt > 0;
      const postedAt = hasCreatedAt ? safeDate(p.createdAt!) : null;
      const countryCode = (p.country ?? '').trim().toUpperCase();
      const structuredCountries =
        countryCode.length === 2 && isCountryCode(countryCode) ? [countryCode] : [];

      return {
        companyId: target.companyId,
        companyName: target.companyName,
        atsType: 'LEVER',
        boardToken: target.atsToken,
        externalId: p.id,
        title: p.text,
        primaryLocation,
        secondaryLocations,
        rawLocation,
        structuredCountries,
        workplace: workplaceFromText(p.workplaceType ?? ''),
        department: p.categories?.department?.trim() || p.categories?.team?.trim() || null,
        employmentType: p.categories?.commitment?.trim() || null,
        descriptionHtmlOrText: bodyParts.join('\n\n'),
        url: p.hostedUrl,
        applyUrl: p.applyUrl ?? p.hostedUrl,
        postedAt,
        postedAtKnown: hasCreatedAt,
      };
    });

    rememberResponse(target.companyId, url, resp, candidates.length);
    return {
      provider: 'LEVER',
      boardToken: target.atsToken,
      candidates,
      listedInFull: true,
      rawFetchedCount: parsed.data.length,
    };
  },
};

// --- 3. Ashby Discovery Adapter ---

const AshbyJobSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    department: z.string().nullable().optional(),
    team: z.string().nullable().optional(),
    employmentType: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    secondaryLocations: z
      .array(z.object({ location: z.string().nullable().optional() }).passthrough())
      .optional()
      .default([]),
    publishedAt: z.string().nullable().optional(),
    isListed: z.boolean().nullable().optional().default(true),
    isRemote: z.boolean().nullable().optional().default(false),
    workplaceType: z.string().nullable().optional(),
    jobUrl: z.string(),
    applyUrl: z.string().nullable().optional(),
    descriptionHtml: z.string().nullable().optional(),
    descriptionPlain: z.string().nullable().optional(),
    address: z
      .object({
        postalAddress: z
          .object({
            addressCountry: z.string().nullable().optional(),
            addressLocality: z.string().nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const AshbyResponseSchema = z.object({
  jobs: z.array(AshbyJobSchema),
});

export const ashbyDiscoveryAdapter: JobSourceAdapter = {
  provider: 'ASHBY',
  supports: (t) => t.atsType === 'ASHBY',
  async fetchCandidates(target) {
    const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(target.atsToken)}`;
    const resp = await fetchWithRetry(url, {
      init: { headers: conditionalHeaders(target.companyId, url) },
    });
    const raw: unknown = await resp.json();
    const parsed = AshbyResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Ashby schema invalid for "${target.atsToken}": ${parsed.error.message}`);
    }

    const listedJobs = parsed.data.jobs.filter((j) => j.isListed !== false);
    const candidates: DiscoveredJobCandidate[] = listedJobs.map((j) => {
      const primaryLocation = (j.location ?? '').trim();
      const secondaryLocations = j.secondaryLocations
        .map((s) => (s.location ?? '').trim())
        .filter((s) => s.length > 0 && s !== primaryLocation);
      const wpSuffix = j.workplaceType ? ` (${j.workplaceType})` : '';
      const rawLocation = `${[primaryLocation, ...secondaryLocations].filter(Boolean).join(' / ')}${wpSuffix}`.trim();

      const country = findCountry(j.address?.postalAddress?.addressCountry ?? '');
      const structuredCity = j.address?.postalAddress?.addressLocality?.trim() || null;

      let postedAt: Date | null = null;
      let postedAtKnown = false;
      if (j.publishedAt) {
        const d = new Date(j.publishedAt);
        if (!Number.isNaN(d.getTime())) {
          postedAt = d;
          postedAtKnown = true;
        }
      }

      const workplace: WorkplaceCode = j.isRemote
        ? 'REMOTE'
        : workplaceFromText(j.workplaceType ?? '');

      return {
        companyId: target.companyId,
        companyName: target.companyName,
        atsType: 'ASHBY',
        boardToken: target.atsToken,
        externalId: j.id,
        title: j.title,
        primaryLocation,
        secondaryLocations,
        rawLocation,
        structuredCountries: country ? [country.code] : [],
        structuredCity,
        workplace,
        department: j.department?.trim() || j.team?.trim() || null,
        employmentType: j.employmentType?.trim() || null,
        descriptionHtmlOrText: j.descriptionHtml || j.descriptionPlain || '',
        url: j.jobUrl,
        applyUrl: j.applyUrl ?? j.jobUrl,
        postedAt,
        postedAtKnown,
      };
    });

    rememberResponse(target.companyId, url, resp, candidates.length);
    return {
      provider: 'ASHBY',
      boardToken: target.atsToken,
      candidates,
      listedInFull: true,
      rawFetchedCount: listedJobs.length,
    };
  },
};

// --- 4. SmartRecruiters Discovery Adapter (with pagination + pre-detail filtering) ---

const SR_PAGE_LIMIT = 100;
const SR_MAX_PAGES = 4; // Up to 400 rows per board
const SR_MAX_DETAILS = 40;
const SR_DETAIL_DELAY_MS = 150;

const SrLocationSchema = z
  .object({
    city: z.string().nullable().optional(),
    region: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    fullLocation: z.string().nullable().optional(),
    remote: z.boolean().optional().default(false),
    hybrid: z.boolean().optional().default(false),
  })
  .passthrough();

const SrListPostingSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    releasedDate: z.string().nullable().optional(),
    location: SrLocationSchema.nullable().optional(),
    department: z
      .object({ label: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    experienceLevel: z
      .object({ label: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    typeOfEmployment: z
      .object({ label: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    ref: z.string().nullable().optional(),
  })
  .passthrough();

const SrListResponseSchema = z
  .object({
    totalFound: z.number().optional(),
    content: z.array(z.unknown()),
  })
  .passthrough();

const SrDetailResponseSchema = z
  .object({
    id: z.string(),
    postingUrl: z.string().nullable().optional(),
    applyUrl: z.string().nullable().optional(),
    jobAd: z
      .object({
        sections: z
          .object({
            companyDescription: z.object({ text: z.string().optional() }).nullable().optional(),
            jobDescription: z.object({ text: z.string().optional() }).nullable().optional(),
            qualifications: z.object({ text: z.string().optional() }).nullable().optional(),
            additionalInformation: z.object({ text: z.string().optional() }).nullable().optional(),
          })
          .nullable()
          .optional(),
      })
      .nullable()
      .optional(),
  })
  .passthrough();

export const smartRecruitersDiscoveryAdapter: JobSourceAdapter = {
  provider: 'SMARTRECRUITERS',
  supports: (t) => t.atsType === 'SMARTRECRUITERS',
  async fetchCandidates(target, ctx) {
    const allPostings: z.infer<typeof SrListPostingSchema>[] = [];
    let totalFound: number | undefined;
    let offset = 0;

    for (let page = 0; page < SR_MAX_PAGES; page++) {
      const listUrl = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(target.atsToken)}/postings?limit=${SR_PAGE_LIMIT}&offset=${offset}`;
      const resp = await fetchWithRetry(listUrl, {
        init: page === 0 ? { headers: conditionalHeaders(target.companyId, listUrl) } : undefined,
      });
      const raw: unknown = await resp.json();
      const parsed = SrListResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `SmartRecruiters list schema invalid for "${target.atsToken}": ${parsed.error.message}`,
        );
      }
      if (page === 0) {
        totalFound = parsed.data.totalFound;
      }
      for (const item of parsed.data.content) {
        const row = SrListPostingSchema.safeParse(item);
        if (row.success) allPostings.push(row.data);
      }
      if (
        parsed.data.content.length < SR_PAGE_LIMIT ||
        (totalFound !== undefined && allPostings.length >= totalFound)
      ) {
        break;
      }
      offset += SR_PAGE_LIMIT;
    }

    const listedInFull = totalFound !== undefined && allPostings.length >= totalFound;
    let detailsFetched = 0;
    const candidates: DiscoveredJobCandidate[] = [];

    for (const p of allPostings) {
      const loc = p.location ?? null;
      const city = loc?.city?.trim() || null;
      const countryRaw = (loc?.country ?? '').trim().toUpperCase();
      const structuredCountries =
        countryRaw.length === 2 && isCountryCode(countryRaw) ? [countryRaw] : [];
      const workplace: WorkplaceCode = loc?.remote
        ? 'REMOTE'
        : loc?.hybrid
          ? 'HYBRID'
          : 'UNKNOWN';

      const parts = [loc?.city, loc?.region, loc?.country]
        .map((v) => (v ?? '').trim())
        .filter(Boolean);
      const primaryLocation = (loc?.fullLocation ?? '').trim() || parts.join(', ');

      // Pre-filter on title & primary location BEFORE making a per-posting detail request
      const wantsDetail =
        ctx.shouldFetchDetail === undefined ||
        ctx.shouldFetchDetail({
          title: p.name,
          primaryLocation,
          structuredCountries,
          workplace,
        });

      let descriptionHtmlOrText = '';
      let url = `https://jobs.smartrecruiters.com/${encodeURIComponent(target.atsToken)}/${encodeURIComponent(p.id)}`;
      let applyUrl: string | null = null;

      if (wantsDetail && detailsFetched < SR_MAX_DETAILS) {
        detailsFetched++;
        const detailUrl = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(target.atsToken)}/postings/${encodeURIComponent(p.id)}`;
        try {
          const detailResp = await fetchWithRetry(detailUrl, { timeoutMs: 8_000 });
          const detailRaw: unknown = await detailResp.json();
          const detail = SrDetailResponseSchema.safeParse(detailRaw);
          if (detail.success) {
            const sec = detail.data.jobAd?.sections;
            descriptionHtmlOrText = [
              sec?.companyDescription?.text,
              sec?.jobDescription?.text,
              sec?.qualifications?.text,
              sec?.additionalInformation?.text,
            ]
              .filter(Boolean)
              .join('\n\n');
            url = detail.data.postingUrl?.trim() || detail.data.applyUrl?.trim() || url;
            applyUrl = detail.data.applyUrl?.trim() || url;
          }
        } catch {
          // Keep list-level candidate if detail fetch fails
        }
        if (SR_DETAIL_DELAY_MS > 0) {
          await sleep(SR_DETAIL_DELAY_MS);
        }
      }

      let postedAt: Date | null = null;
      let postedAtKnown = false;
      if (p.releasedDate) {
        const d = new Date(p.releasedDate);
        if (!Number.isNaN(d.getTime())) {
          postedAt = d;
          postedAtKnown = true;
        }
      }

      candidates.push({
        companyId: target.companyId,
        companyName: target.companyName,
        atsType: 'SMARTRECRUITERS',
        boardToken: target.atsToken,
        externalId: p.id,
        title: p.name,
        primaryLocation,
        rawLocation: primaryLocation,
        structuredCountries,
        structuredCity: city,
        workplace,
        department: p.department?.label?.trim() || null,
        employmentType: p.typeOfEmployment?.label?.trim() || null,
        seniority: p.experienceLevel?.label?.trim() || null,
        descriptionHtmlOrText,
        url,
        applyUrl,
        postedAt,
        postedAtKnown,
      });
    }

    return {
      provider: 'SMARTRECRUITERS',
      boardToken: target.atsToken,
      candidates,
      listedInFull,
      rawFetchedCount: allPostings.length,
    };
  },
};

// --- 5. Recruitee Discovery Adapter ---

const RecruiteeOfferSchema = z
  .object({
    id: z.union([z.string(), z.number()]).transform((v) => String(v)),
    title: z.string(),
    slug: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    careers_url: z.string().nullable().optional(),
    published_at: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    country_code: z.string().nullable().optional(),
    department: z.string().nullable().optional(),
    remote: z.boolean().nullable().optional(),
    hybrid: z.boolean().nullable().optional(),
    on_site: z.boolean().nullable().optional(),
    description: z.string().nullable().optional(),
    requirements: z.string().nullable().optional(),
  })
  .passthrough();

const RecruiteeResponseSchema = z
  .object({
    offers: z.array(z.unknown()),
  })
  .passthrough();

function parseRecruiteeDateOpt(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(s.trim());
  const d = new Date(m ? `${m[1]}T${m[2]}Z` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const recruiteeDiscoveryAdapter: JobSourceAdapter = {
  provider: 'RECRUITEE',
  supports: (t) => t.atsType === 'RECRUITEE',
  async fetchCandidates(target) {
    const url = `https://${encodeURIComponent(target.atsToken)}.recruitee.com/api/offers/`;
    const resp = await fetchWithRetry(url, {
      init: { headers: conditionalHeaders(target.companyId, url) },
    });
    const raw: unknown = await resp.json();
    const top = RecruiteeResponseSchema.safeParse(raw);
    if (!top.success) {
      throw new Error(`Recruitee schema invalid for "${target.atsToken}": ${top.error.message}`);
    }

    const candidates: DiscoveredJobCandidate[] = [];
    for (const item of top.data.offers) {
      const parsed = RecruiteeOfferSchema.safeParse(item);
      if (!parsed.success) continue;
      const o = parsed.data;
      if (o.status && o.status !== 'published') continue;

      const offerUrl =
        o.careers_url?.trim() ||
        (o.slug ? `https://${target.atsToken}.recruitee.com/o/${o.slug}` : '');
      if (!offerUrl) continue;

      const cc = (o.country_code ?? '').trim().toUpperCase();
      const structuredCountries = cc.length === 2 && isCountryCode(cc) ? [cc] : [];
      const city = o.city?.trim() || null;
      const primaryLocation =
        (o.location ?? '').trim() ||
        [city, o.country?.trim()].filter(Boolean).join(', ');

      const workplace: WorkplaceCode = o.remote
        ? 'REMOTE'
        : o.hybrid
          ? 'HYBRID'
          : o.on_site
            ? 'ONSITE'
            : 'UNKNOWN';

      const postedAt = parseRecruiteeDateOpt(o.published_at ?? o.created_at);

      candidates.push({
        companyId: target.companyId,
        companyName: target.companyName,
        atsType: 'RECRUITEE',
        boardToken: target.atsToken,
        externalId: o.id,
        title: o.title,
        primaryLocation,
        rawLocation: primaryLocation,
        structuredCountries,
        structuredCity: city,
        workplace,
        department: o.department?.trim() || null,
        descriptionHtmlOrText: [o.description, o.requirements].filter(Boolean).join('\n\n'),
        url: offerUrl,
        applyUrl: offerUrl,
        postedAt,
        postedAtKnown: postedAt !== null,
      });
    }

    rememberResponse(target.companyId, url, resp, candidates.length);
    return {
      provider: 'RECRUITEE',
      boardToken: target.atsToken,
      candidates,
      listedInFull: true,
      rawFetchedCount: candidates.length,
    };
  },
};

// --- 6. Comeet Discovery Adapter (Isolated + Feature-Flagged) ---

const comeetDiscoveryAdapter: JobSourceAdapter = {
  provider: 'COMEET',
  supports: (t, ctx) =>
    (t.provider === 'COMEET' || parseComeetBoardToken(t.atsToken) !== null) &&
    isComeetAllowed(ctx, t.atsToken),
  async fetchCandidates(target, ctx) {
    const res = await fetchComeetDiscovery(
      {
        companyId: target.companyId,
        companyName: target.companyName,
        boardToken: target.atsToken,
      },
      ctx,
    );
    return {
      provider: 'COMEET',
      boardToken: target.atsToken,
      candidates: res.candidates,
      listedInFull: res.listedInFull,
      rawFetchedCount: res.candidates.length,
    };
  },
};

// --- 7. Fallback Vendor Adapter for Renaski's other approved public ATS vendors ---
// (WORKABLE, BREEZY, BAMBOOHR, PINPOINT, RIPPLING, PERSONIO, TEAMTAILOR)

const OTHER_APPROVED_VENDORS: ReadonlySet<AtsType> = new Set([
  'WORKABLE',
  'BREEZY',
  'BAMBOOHR',
  'PINPOINT',
  'RIPPLING',
  'PERSONIO',
  'TEAMTAILOR',
]);

const otherVendorDiscoveryAdapter: JobSourceAdapter = {
  provider: 'VENDOR_FALLBACK',
  supports: (t) => OTHER_APPROVED_VENDORS.has(t.atsType),
  async fetchCandidates(target) {
    const jobs = await fetchOne({
      id: target.companyId,
      name: target.companyName,
      atsType: target.atsType,
      atsToken: target.atsToken,
    });
    const candidates: DiscoveredJobCandidate[] = jobs.map((j) => ({
      companyId: target.companyId,
      companyName: target.companyName,
      atsType: target.atsType,
      boardToken: target.atsToken,
      externalId: j.externalId,
      title: j.title,
      employer: j.employer ?? null,
      primaryLocation: (j.location.split(';')[0] ?? j.location).trim(),
      rawLocation: j.location,
      structuredCountries: j.locationHints?.countries ?? [],
      workplace: j.locationHints?.workplace ?? 'UNKNOWN',
      descriptionHtmlOrText: j.description,
      url: j.url,
      applyUrl: j.url,
      postedAt: j.undated ? null : j.postedAt,
      postedAtKnown: !j.undated,
      sourceUpdatedAt: j.sourceUpdatedAt ?? null,
    }));

    return {
      provider: target.atsType,
      boardToken: target.atsToken,
      candidates,
      listedInFull: true,
      rawFetchedCount: candidates.length,
    };
  },
};

const DISCOVERY_ADAPTERS: readonly JobSourceAdapter[] = [
  comeetDiscoveryAdapter,
  greenhouseDiscoveryAdapter,
  leverDiscoveryAdapter,
  ashbyDiscoveryAdapter,
  smartRecruitersDiscoveryAdapter,
  recruiteeDiscoveryAdapter,
  otherVendorDiscoveryAdapter,
];

export function resolveDiscoveryAdapter(
  target: DiscoveryBoardTarget,
  ctx: DiscoveryAdapterContext,
): JobSourceAdapter | null {
  for (const adapter of DISCOVERY_ADAPTERS) {
    if (adapter.supports(target, ctx)) return adapter;
  }
  return null;
}
