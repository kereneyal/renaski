import { createHash } from 'node:crypto';
import type { ParsedMail } from './eml';
import { mailJobId, type MailCandidate } from './extract';
import { AUTO_IMPORT_VERIFIED_SOURCES, isSourceProvider, parseSourceMail, type SourceProvider } from './gmail-import-sources';
import { clipText, normalizeUrlKey, storableText } from '../text-utils';
import type { AtsTenant } from './gmail-import-employer';
import { cleanEmployer } from '../employer';
import { senderApproved, zeroCounts, type Allowlist, type RunCounts } from './gmail-import-policy';
import { evaluateDiscoverFit, type FitCareerItemInput, type FitListingInput, type FitProfileInput } from '../discover/fit';
import type { LinkableClaim } from '../fit/claim-links';

/*
 * Phase 3 planning (ADR 1027 / 1041 addenda). Pure and deterministic: the same
 * messages, allowlist and profile always give the same plan. Nothing here
 * reads the database, the network or the clock, and nothing returned keeps a
 * message body, a subject or a sender address. A plan is an in-memory list of
 * what would be imported; committing it is a separate step.
 */

/**
 * The relevance verdict for one candidate. `high` is the deterministic `strong`
 * band of fit.ts (score >= 80, evidence present, no hard constraint). `other`
 * is every scored band below it. `unscored` means the evidence was not enough
 * to judge, so the candidate goes to Review and is never imported on its own.
 */
export type Relevance = 'high' | 'other' | 'unscored';

export interface RelevanceContext {
  profile: FitProfileInput;
  careerItems: readonly FitCareerItemInput[];
  claims: readonly LinkableClaim[];
}

const MAX_TITLE_CHARS = 150;
const MAX_DESCRIPTION_CHARS = 4_000;
const MAX_LOCATION_CHARS = 100;

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

/** The fit band for one candidate with the given claims. */
function bandWith(candidate: MailCandidate, ctx: RelevanceContext, claims: readonly LinkableClaim[]) {
  const descriptionText = [candidate.context, candidate.descriptionPreview ?? ''].join('\n').trim();
  const listing: FitListingInput = {
    id: 0,
    title: candidate.title,
    normalizedTitle: candidate.title.trim().toLowerCase(),
    seniority: null,
    primaryLocation: '',
    countries: [],
    regions: [],
    city: null,
    workplace: 'UNKNOWN',
    locationConfidence: 'unknown',
    department: null,
    descriptionText,
    contentHash: sha(`${candidate.key}\n${descriptionText}`),
  };
  return evaluateDiscoverFit({ profile: ctx.profile, listing, careerItems: ctx.careerItems, claims }).band;
}

/** Folded text for comparing a role or an employer with the candidate's. */
const folded = (value: string | null | undefined): string => (value ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * A confirmed career item matches the posting structurally: its role is named
 * in the title, or its employer is the posting's employer. Location is not
 * known from the mail, so it is not used. Claims never count here.
 */
function structuralCareerMatch(candidate: MailCandidate, careerItems: RelevanceContext['careerItems']): boolean {
  const title = folded(candidate.title);
  const company = folded(candidate.company);
  return careerItems.some((item) => {
    const role = folded(item.role);
    const employer = folded(item.employer);
    if (role.length >= 3 && title.length > 0 && (title.includes(role) || role.includes(title))) return true;
    return employer.length >= 2 && company.length >= 2 && employer === company;
  });
}

/**
 * The fit judgement for one mail candidate. Deterministic, no AI.
 * - Career items alone reaching strong: high.
 * - With verified claims the band may reach strong, but only if a career item also matches the posting structurally.
 *   A claim alone never makes a posting high (no false positive from claims). Claims can lift a posting that
 *   the career items would leave short of strong, when that structural match is present (fewer false negatives).
 * - Unscored when the evidence is not enough to judge at all.
 */
export function judgeRelevance(candidate: MailCandidate, ctx: RelevanceContext): Relevance {
  const withClaims = bandWith(candidate, ctx, ctx.claims);
  if (withClaims === 'insufficient_evidence') return 'unscored';
  if (withClaims !== 'strong') return 'other';
  if (bandWith(candidate, ctx, []) === 'strong') return 'high';
  return ctx.claims.length > 0 && structuralCareerMatch(candidate, ctx.careerItems) ? 'high' : 'other';
}

const RELEVANCE_RANK: Record<Relevance, number> = { unscored: 0, other: 1, high: 2 };

/**
 * The verdict over every active profile: a posting is judged on the profile it fits best. One verdict per posting,
 * so a posting that matches several profiles is still planned, and written, once.
 */
export function judgeRelevanceAcross(candidate: MailCandidate, contexts: readonly RelevanceContext[]): Relevance {
  let best: Relevance = 'unscored';
  for (const ctx of contexts) {
    const verdict = judgeRelevance(candidate, ctx);
    if (RELEVANCE_RANK[verdict] > RELEVANCE_RANK[best]) best = verdict;
    if (best === 'high') break;
  }
  return best;
}

export type RefusalReason = 'COMPANY_UNRESOLVED' | 'URL_INVALID' | 'DIGEST_TITLE' | 'PARSER_UNSUPPORTED' | 'SOURCE_PREVIEW_ONLY';

/** One posting that would be written: every field the job row needs, and nothing from the mail beyond the posting's own text. */
export interface WritableJob {
  /** The same key the saved-mail import uses, so dedupe lines up across both paths. */
  externalId: string;
  url: string;
  title: string;
  /** The posting's own text as the mail shows it (its context and short preview). Never the subject, the sender or the body. */
  description: string;
  /** The posting's location as the board names it, or empty. Never guessed. */
  location: string;
  /** The real employer named in the posting. Resolved against stored companies before any write; never created from here. */
  companyName: string;
  /** The ATS tenant named by the posting's own link, if it is one. A hint only: it matches only a stored company of that tenant. */
  atsTenant: AtsTenant | null;
  /** Which board or feed the mail came from, by its sender domain. A label only, never the employer. */
  provider: MessageProvider;
  postedAt: Date;
  postedAtKnown: boolean;
  /** Index of the message in the run, so the caller can find it without a Gmail id being kept here. */
  messageIndex: number;
}

const MESSAGE_PROVIDERS = ['indeed', 'linkedin', 'himalayas', 'glassdoor', 'other'] as const;
export type MessageProvider = (typeof MESSAGE_PROVIDERS)[number];

const PROVIDER_BY_DOMAIN: Readonly<Record<string, MessageProvider>> = {
  'indeed.com': 'indeed',
  'linkedin.com': 'linkedin',
  'himalayas.app': 'himalayas',
  'glassdoor.com': 'glassdoor',
};

export type SenderSupport = 'auto' | 'preview' | 'unsupported';

/** What a sender can do: auto-import (a verified source), preview only (a known board not yet verified), or unsupported. */
export function senderSupport(address: string): SenderSupport {
  const at = address.lastIndexOf('@');
  const provider = providerOf(at > 0 ? address.slice(at + 1) : null);
  if (provider === 'other') return 'unsupported';
  return (AUTO_IMPORT_VERIFIED_SOURCES as readonly string[]).includes(provider) ? 'auto' : 'preview';
}

/** Where a sender's domain comes from, as one of the known boards, or other. Subdomains count. */
export function providerOf(domain: string | null): MessageProvider {
  if (!domain) return 'other';
  const d = domain.toLowerCase();
  for (const [known, provider] of Object.entries(PROVIDER_BY_DOMAIN)) {
    if (d === known || d.endsWith(`.${known}`)) return provider;
  }
  return 'other';
}

/** Names that are a mailbox, a board or a generic label, never an employer. Compared after folding case and punctuation. */
const NOT_AN_EMPLOYER = new Set([
  'gmail', 'google', 'indeed', 'linkedin', 'himalayas', 'glassdoor', 'jobs', 'job', 'careers', 'career', 'job alert', 'job alerts',
  'jobalerts', 'noreply', 'no reply', 'donotreply', 'recruiting', 'recruiter', 'team', 'support', 'hr', 'notifications', 'alerts',
  'unknown', 'company', 'employer', 'the company', 'confidential', 'undisclosed',
]);

const fold = (value: string): string => value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The employer the posting names, or null when it cannot be trusted: empty, a
 * mailbox or board name, the sender's own brand, or a placeholder. Null is
 * COMPANY_UNRESOLVED; nothing is guessed from the sender.
 */
export function trustedEmployer(candidateCompany: string | null, senderDomain: string | null): string | null {
  const name = cleanEmployer(candidateCompany?.normalize('NFC') ?? null);
  if (!name || name.length < 2) return null;
  const folded = fold(name);
  if (folded.length === 0 || NOT_AN_EMPLOYER.has(folded)) return null;
  if (senderDomain) {
    const brand = fold(senderDomain.toLowerCase().split('.')[0] ?? '');
    if (brand.length > 0 && folded.replace(/ /g, '') === brand.replace(/ /g, '')) return null;
  }
  return name;
}

/** "10 more jobs", "view all": a link to a list, not a posting. Never a job. */
const DIGEST_TITLE = /\b\d+\s+(more|other|new|similar|additional|jobs?\s+like)\b|\bview all\b|\bsee all\b|\bmore jobs\b/i;

export interface PlannedImport {
  /** The stored external id this posting would get: the same key the saved-mail import uses, so dedupe lines up. */
  externalId: string;
  url: string;
  title: string;
  company: string | null;
  /** Index of the message in the run, so the caller can find it without a Gmail id being kept here. */
  messageIndex: number;
}

export interface PlanInput {
  messages: readonly ParsedMail[];
  now: Date;
  allowlist: Allowlist;
  /** Candidates considered per run across all messages. */
  maxCandidates: number;
  /** Imports allowed per run. Anything past it is left for Review, not dropped. */
  maxImported: number;
  /** External ids already stored, from the database, for dedupe. */
  existingExternalIds: ReadonlySet<string>;
  /** Sources allowed to write automatically. Defaults to the verified list; any other source is preview-only. */
  verifiedSources?: readonly SourceProvider[];
  judge: (candidate: MailCandidate) => Relevance;
}

/** A relevant posting from a source that has not passed the layout check: shown in the preview by title, source and reason only. */
export interface PreviewOnlyItem {
  title: string;
  source: MessageProvider;
  reason: 'SOURCE_PREVIEW_ONLY';
}

const MAX_PREVIEW_ONLY = 200;

/** Why a posting is in Review or Skipped. Refusals reuse their own reasons; the rest are the planner's verdicts. */
export type PostingReason = 'NOT_ENOUGH_EVIDENCE' | 'BELOW_STRONG' | 'IMPORT_CAP' | RefusalReason;

/** One posting that was not written, shown so the person can see what happened. No link, no body text. */
export interface ReviewPosting {
  title: string;
  company: string;
  source: MessageProvider;
  verdict: 'review' | 'skipped';
  reason: PostingReason;
}

export interface PlanResult {
  counts: RunCounts;
  /** Review and skipped postings, in the order they were read. */
  postings: ReviewPosting[];
  /** Index of the message where the candidate limit stopped the planner, or null. Messages from here on were not planned. */
  limitIndex: number | null;
  /** Postings held back as preview-only, in the order they were read. */
  previewOnly: PreviewOnlyItem[];
  /** Messages read in the run, by the board that sent them (`other` for every sender this version does not parse). */
  messagesBySource: Record<MessageProvider, number>;
  /** Relevant postings that will be written. */
  writable: WritableJob[];
  /** Relevant postings that will not be written, counted by reason. */
  refused: Partial<Record<RefusalReason, number>>;
}

/**
 * Plans one run. Order matters and is fixed: sender allowlist, then extraction,
 * then dedupe (stored or already seen in this run), then relevance, then the
 * import cap. A message whose sender is not on the allowlist is never read for
 * candidates. Irrelevant postings are rejected, never imported.
 */
/**
 * Plans one run. Order is fixed: sender allowlist, then the sender's dedicated
 * parser (an unknown sender is PARSER_UNSUPPORTED, never parsed for postings),
 * then dedupe by canonical link (stored or already seen in this run), then
 * relevance, then the employer and the link, then the import cap. Nothing is
 * written from a posting that is not relevant, has no trusted employer, or has
 * no canonical link: those are refused or sent to review, with the reason counted.
 */
export function planImport(input: PlanInput): PlanResult {
  const counts = zeroCounts();
  const writable: WritableJob[] = [];
  const refused: Partial<Record<RefusalReason, number>> = {};
  const verified = input.verifiedSources ?? AUTO_IMPORT_VERIFIED_SOURCES;
  const previewOnly: PreviewOnlyItem[] = [];
  const messagesBySource: Record<MessageProvider, number> = { indeed: 0, linkedin: 0, himalayas: 0, glassdoor: 0, other: 0 };
  const refuse = (reason: RefusalReason, row?: { title: string; company: string; source: MessageProvider }): void => {
    refused[reason] = (refused[reason] ?? 0) + 1;
    counts.review += 1;
    if (row) postings.push({ ...row, verdict: 'review', reason });
  };
  const seen = new Set<string>();
  let considered = 0;
  let limitIndex: number | null = null;
  const postings: ReviewPosting[] = [];
  const rowOf = (posting: { title: string; company: string | null }, source: MessageProvider) => ({
    title: clipText(posting.title.normalize('NFC'), MAX_TITLE_CHARS),
    company: clipText((posting.company ?? '').normalize('NFC'), MAX_TITLE_CHARS),
    source,
  });

  input.messages.forEach((mail, messageIndex) => {
    if (limitIndex !== null) return;
    counts.messages += 1;
    messagesBySource[providerOf(mail.from?.domain ?? null)] += 1;
    const from = mail.from?.address ?? null;
    if (!from || !senderApproved(input.allowlist, from)) {
      counts.rejected += 1;
      return;
    }
    const provider = providerOf(mail.from?.domain ?? null);
    const parsed = isSourceProvider(provider) ? parseSourceMail(provider, mail) : { ok: false as const, reason: 'PARSER_UNSUPPORTED' as const };
    if (!parsed.ok) {
      refuse('PARSER_UNSUPPORTED');
      return;
    }
    for (const posting of parsed.postings) {
      if (considered >= input.maxCandidates) {
        limitIndex = messageIndex;
        return;
      }
      considered += 1;
      counts.candidates += 1;
      const key = posting.url ?? `no-link:${posting.title}`;
      const externalId = mailJobId(normalizeUrlKey(posting.url) ?? key);
      if (input.existingExternalIds.has(externalId) || seen.has(externalId)) {
        counts.duplicate += 1;
        continue;
      }
      seen.add(externalId);
      const candidate: MailCandidate = {
        key,
        url: posting.url ?? '',
        title: posting.title,
        company: posting.company,
        context: posting.location ?? '',
        descriptionPreview: posting.description,
        confidence: 'high',
        reasons: [],
      };
      const verdict = input.judge(candidate);
      if (verdict === 'unscored') {
        counts.review += 1;
        postings.push({ ...rowOf(posting, provider), verdict: 'review', reason: 'NOT_ENOUGH_EVIDENCE' });
        continue;
      }
      if (verdict === 'other') {
        counts.rejected += 1;
        postings.push({ ...rowOf(posting, provider), verdict: 'skipped', reason: 'BELOW_STRONG' });
        continue;
      }
      // Relevant. Everything below either writes the row or says why it did not.
      if (DIGEST_TITLE.test(posting.title)) {
        refuse('DIGEST_TITLE', rowOf(posting, provider));
        continue;
      }
      const companyName = trustedEmployer(posting.company, mail.from?.domain ?? null);
      if (!companyName) {
        refuse('COMPANY_UNRESOLVED', rowOf(posting, provider));
        continue;
      }
      if (posting.url === null) {
        refuse('URL_INVALID', rowOf(posting, provider));
        continue;
      }
      // A source that has not passed the layout check is shown in the preview and never written automatically. Other sources are not affected.
      if (!isSourceProvider(provider) || !verified.includes(provider)) {
        refuse('SOURCE_PREVIEW_ONLY');
        if (previewOnly.length < MAX_PREVIEW_ONLY) {
          previewOnly.push({ title: clipText(posting.title.normalize('NFC'), MAX_TITLE_CHARS), source: provider, reason: 'SOURCE_PREVIEW_ONLY' });
        }
        continue;
      }
      if (writable.length >= input.maxImported) {
        counts.review += 1;
        postings.push({ ...rowOf(posting, provider), verdict: 'review', reason: 'IMPORT_CAP' });
        continue;
      }
      writable.push({
        externalId,
        url: posting.url,
        title: clipText(posting.title.normalize('NFC'), MAX_TITLE_CHARS),
        description: storableText(clipText([posting.title, posting.location ?? '', posting.description].filter((x) => x.trim().length > 0).join('\n\n'), MAX_DESCRIPTION_CHARS)),
        location: clipText((posting.location ?? '').normalize('NFC'), MAX_LOCATION_CHARS),
        companyName,
        // None of the three boards names an ATS tenant, so no link is matched to a tenant (see the resolver).
        atsTenant: null,
        provider,
        postedAt: mail.date && mail.date.getTime() <= input.now.getTime() ? mail.date : input.now,
        postedAtKnown: false,
        messageIndex,
      });
      counts.imported += 1;
    }
  });
  return { counts, messagesBySource, writable, refused, previewOnly, postings, limitIndex };
}

/**
 * The end of a slice that the candidate limit cut short: just after the newest message from `limitIndex` on, and
 * never past the slice's own end. Null when that would not move the cursor past `floor`, so a run cannot loop on
 * the same slice. Messages from `limitIndex` on are the ones that were not planned.
 */
export function limitedSliceEnd(sliceEnd: Date, floor: Date, limitIndex: number, receivedAt: readonly Date[]): Date | null {
  let newest = 0;
  for (let k = limitIndex; k < receivedAt.length; k++) newest = Math.max(newest, receivedAt[k]!.getTime());
  const end = Math.min(sliceEnd.getTime(), newest + 1_000);
  return end > floor.getTime() ? new Date(end) : null;
}

/** Facts about one job created by a run, read at undo time. Only what decides whether the person changed it. */
export interface ImportedJobFacts {
  status: string;
  appliedAt: Date | null;
  pipelineStage: string | null;
  applicationNotes: string | null;
  descriptionOriginal: string | null;
  stageEventCount: number;
  interactionCount: number;
  documentCount: number;
  hasPack: boolean;
}

/**
 * Undo removes a job only when nothing the person did is attached to it: still in
 * the status the import gave it (NEW), never applied to, no notes, no stage history,
 * no contact or documents, no refreshed description, no application pack. A
 * changed job is kept and counted, never deleted silently (decision, Phase 3 plan).
 */
export type UndoVerdict = 'remove' | 'keep-changed';

export function undoVerdict(facts: ImportedJobFacts): UndoVerdict {
  const changed =
    facts.status !== 'NEW' ||
    facts.appliedAt !== null ||
    facts.pipelineStage !== null ||
    (facts.applicationNotes !== null && facts.applicationNotes.trim().length > 0) ||
    facts.descriptionOriginal !== null ||
    facts.stageEventCount > 0 ||
    facts.interactionCount > 0 ||
    facts.documentCount > 0 ||
    facts.hasPack;
  return changed ? 'keep-changed' : 'remove';
}
