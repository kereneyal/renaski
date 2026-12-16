import { cleanEmployer } from '../employer';
import { isBlockedPostingHost } from '../jobs/blocked-hosts';
import { withoutMailTokens } from '../posting-id';
import { clipText, extractAtsToken, hashShortId, normalizeUrlKey, storableText } from '../text-utils';
import type { NormalizedJob } from '../types';
import type { MailLink, ParsedMail } from './eml';

/*
 * The postings a saved mail points at (ADR 1027), pure. A job alert, a
 * recruiter's note, a newsletter: every link is weighed by what code can see
 * — an applicant-tracking address, a job-shaped path, a title that names a
 * role — and handed to the person as a candidate with its confidence and the
 * reasons for it. Nothing is fetched to check: the person reviews, edits and
 * picks, and only what they pick becomes a job.
 */

const CONFIDENCES = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

/** What code saw, in the order the page lists it. */
const CANDIDATE_REASONS = ['ats-link', 'job-path', 'role-title', 'no-role-title', 'tracking-link', 'listing-site', 'title-from-context'] as const;
export type CandidateReason = (typeof CANDIDATE_REASONS)[number];

/** Candidates kept from one mail; an alert lists ten or twenty. */
export const MAX_CANDIDATES = 50;
const MAX_TITLE_CHARS = 150;
const MIN_TITLE_CHARS = 3;
const MAX_COMPANY_CHARS = 80;
const MAX_URL_CHARS = 2_000;
const MAX_DESCRIPTION_PREVIEW_CHARS = 2_000;

export interface MailCandidate {
  /** The link reduced to what identifies the posting (`normalizeUrlKey`): two links that agree are one candidate, and one job. */
  key: string;
  url: string;
  title: string;
  company: string | null;
  /** The words after the link (a place, a salary), kept for the description. */
  context: string;
  /** Short job text already present in the mail; never fetched from a link. */
  descriptionPreview?: string;
  confidence: Confidence;
  reasons: CandidateReason[];
}

export interface MailExtraction {
  candidates: MailCandidate[];
  /** Links looked at and left out: unsubscribe, social, images, the sender's home page, links that name no posting. */
  ignored: number;
  /** Candidates past `MAX_CANDIDATES`. */
  over: number;
}

/** Words of an anchor that say "open it", not what it is. */
const GENERIC_TEXT = new Set([
  'apply',
  'apply now',
  'apply here',
  'view',
  'view job',
  'view jobs',
  'view all jobs',
  'view more jobs',
  'view details',
  'see job',
  'see jobs',
  'see all jobs',
  'see more',
  'see more jobs',
  'read more',
  'learn more',
  'more',
  'more info',
  'details',
  'job details',
  'click here',
  'here',
  'open',
  'go',
  'הגש מועמדות',
  'הגשת מועמדות',
  'להגשה',
  'לפרטים',
  'לפרטים נוספים',
  'למשרה',
  'צפה במשרה',
  'צפייה במשרה',
  'לכל המשרות',
]);

/** A link no posting hides behind: the mail's own housekeeping. */
const HOUSEKEEPING_RE = /unsubscribe|opt[-_]?out|email[-_]?preferences|manage[-_]?(?:alerts|subscriptions|preferences)|notification[-_]?settings|privacy|terms|cookie|help[-_]?center|\/help\b|support|feedback|view[-_]?in[-_]?browser|webversion|הסר|הסרה/i;
const HOUSEKEEPING_TEXT_RE = /unsubscribe|privacy|terms|preferences|view (?:this|it|email) in (?:your |a )?browser|הסר|הסרה|מדיניות/i;
const SOCIAL_HOSTS = ['facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'youtube.com', 'tiktok.com', 't.me', 'whatsapp.com', 'apps.apple.com', 'play.google.com', 'itunes.apple.com'];
const IMAGE_RE = /\.(?:png|jpe?g|gif|svg|webp|ico|bmp)$/i;

const JOB_PATH_RE = /\/(?:jobs?|careers?|positions?|openings?|vacanc(?:y|ies)|opportunit(?:y|ies)|apply|job-?details?|requisitions?|postings?|roles?|משרות|דרושים)(?:[/?#._-]|$)/i;
const JOB_HOST_RE = /^(?:jobs|careers|career|apply|hiring|join)\./i;

/** Redirectors of mailing services and click trackers: the real address is behind them, and it is never asked for. */
const TRACKING_HOSTS = ['sendgrid.net', 'list-manage.com', 'mcsv.net', 'hubspotlinks.com', 'mandrillapp.com', 'mailgun.org', 'rs6.net', 'cmail19.com', 'cmail20.com', 'exct.net', 'mjt.lu', 'awstrack.me'];
const TRACKING_LABELS = new Set(['click', 'clicks', 'link', 'links', 'email', 'e', 't', 'trk', 'track', 'tracking', 'url', 'r', 'go', 'l', 'mail']);
const TRACKING_PATH_RE = /\/(?:ls\/click|wf\/click|c\/|track\/|click\/|redirect)/i;

/** English role words, whole words; Hebrew ones as written. */
const ROLE_RE =
  /\b(?:engineer(?:ing)?|developer|programmer|architect|devops|sre|qa|tester|analyst|scientist|designer|manager|lead|head of|director|vp|chief|cto|cio|specialist|consultant|administrator|admin|officer|coordinator|intern(?:ship)?|technician|researcher|writer|editor|owner|product|recruiter|support engineer|full[- ]?stack|front[- ]?end|back[- ]?end|data|security)\b/i;
const HEBREW_ROLE_RE = /מפתח|מפתחת|מהנדס|מהנדסת|מתכנת|מתכנתת|מנהל|מנהלת|ראש צוות|אנליסט|מעצב|מעצבת|ארכיטקט|בודק|בודקת|ראש תחום|מנהל מוצר|סטודנט|דרוש|דרושה/;
const DESCRIPTION_HEADING_RE = /^(?:job\s+description(?:\s+preview)?|תיאור\s+(?:המשרה|תפקיד))\s*$/i;
const DESCRIPTION_STOP_RE = /^(?:learn more|view job|apply(?: now)?|this is a bad match|do you want to get more jobs like this\??|למידע נוסף|הגשה(?: למשרה)?)\b/i;

const hostOf = (url: URL): string => url.hostname.toLowerCase().replace(/\.+$/, '');
const onHost = (host: string, list: readonly string[]): boolean => list.some((h) => host === h || host.endsWith(`.${h}`));

function namesRole(text: string): boolean {
  return ROLE_RE.test(text) || HEBREW_ROLE_RE.test(text);
}

function isGeneric(text: string): boolean {
  const words = text.toLowerCase().replace(/[›»→>…!.:]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words.length < MIN_TITLE_CHARS || GENERIC_TEXT.has(words);
}

export function isTrackingLink(url: URL): boolean {
  const host = hostOf(url);
  const label = host.split('.')[0] ?? '';
  return onHost(host, TRACKING_HOSTS) || (TRACKING_LABELS.has(label) && host.split('.').length > 2) || TRACKING_PATH_RE.test(url.pathname);
}

/** A link that cannot be a posting: housekeeping, social, a store, an image, the sender's own front page. */
function ignorable(url: URL, link: MailLink, senderDomain: string | null): boolean {
  const host = hostOf(url);
  if (HOUSEKEEPING_RE.test(url.pathname + url.search) || HOUSEKEEPING_TEXT_RE.test(link.text)) return true;
  if (onHost(host, SOCIAL_HOSTS) || IMAGE_RE.test(url.pathname)) return true;
  const bare = url.pathname.replace(/\/+$/, '') === '' && url.search === '';
  return bare && senderDomain !== null && (host === senderDomain || host.endsWith(`.${senderDomain}`) || senderDomain.endsWith(`.${host}`));
}

/** "Senior Engineer at Acme", "Senior Engineer - Acme", "Senior Engineer | Acme": the role and who hires. */
export function splitTitle(text: string): { title: string; company: string | null } {
  const at = /^(.{3,}?)\s+(?:at|@|ב-|בחברת)\s+(.{2,})$/i.exec(text);
  if (at) return { title: at[1]!.trim(), company: at[2]!.trim() };
  const dash = /^(.{3,}?)\s+[|·•–—-]\s+(.{2,})$/.exec(text);
  if (dash && namesRole(dash[1]!) && !namesRole(dash[2]!)) return { title: dash[1]!.trim(), company: dash[2]!.trim() };
  return { title: text.trim(), company: null };
}

/** The first piece of the context, when it is not itself a role: alerts put the company there ("Acme · Tel Aviv"). */
function companyFromContext(context: string): string | null {
  const first = context.split(/\s+[·•|–—-]\s+/)[0]?.trim() ?? '';
  return first.length >= 2 && first.length <= MAX_COMPANY_CHARS && !namesRole(first) && !/\d{3,}|https?:/.test(first) ? first : null;
}

/** An applicant-tracking token as a name: "acme-labs" → "Acme Labs". A guess the person sees and may correct. */
const tokenName = (token: string): string =>
  token
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

function confidenceOf(reasons: readonly CandidateReason[]): Confidence {
  const link = reasons.includes('ats-link') || reasons.includes('job-path');
  const role = reasons.includes('role-title');
  const tracking = reasons.includes('tracking-link');
  if (link && role && !tracking) return 'high';
  if (role && (link || tracking)) return 'medium';
  return 'low';
}

/**
 * Keeps only an explicitly-labelled description already present in the mail.
 * No "Learn more" link is opened, and the rest of the mail is not retained.
 */
export function descriptionPreviewFromMail(text: string, title: string): string | null {
  if (text.length === 0) return null;
  const lines = text.replace(/\r/g, '').split('\n').map((line) => line.replace(/\s+/g, ' ').trim());
  const titleAt = title.length >= MIN_TITLE_CHARS ? lines.findIndex((line) => line.toLowerCase() === title.toLowerCase()) : -1;
  let headingAt = lines.findIndex((line, index) => index > titleAt && DESCRIPTION_HEADING_RE.test(line));
  if (headingAt < 0) headingAt = lines.findIndex((line) => DESCRIPTION_HEADING_RE.test(line));
  if (headingAt < 0) return null;
  const collected: string[] = [];
  for (const line of lines.slice(headingAt + 1)) {
    if (DESCRIPTION_STOP_RE.test(line)) break;
    if (line.length > 0) collected.push(line);
    if (collected.join(' ').length >= MAX_DESCRIPTION_PREVIEW_CHARS) break;
  }
  const preview = storableText(clipText(collected.join(' '), MAX_DESCRIPTION_PREVIEW_CHARS));
  return preview.length > 0 ? preview : null;
}

function weigh(link: MailLink, mail: ParsedMail): MailCandidate | 'ignored' {
  let url: URL;
  try {
    url = new URL(link.url);
  } catch {
    return 'ignored';
  }
  if (link.url.length > MAX_URL_CHARS || ignorable(url, link, mail.from?.domain ?? null)) return 'ignored';
  const reasons: CandidateReason[] = [];
  const ats = extractAtsToken(link.url);
  if (ats) reasons.push('ats-link');
  const tracking = isTrackingLink(url);
  if (!ats && (JOB_PATH_RE.test(url.pathname) || JOB_HOST_RE.test(hostOf(url)))) reasons.push('job-path');

  // The anchor's own words, else the first line after it when that names a role.
  let words = isGeneric(link.text) ? '' : link.text;
  const firstContext = link.context.split(' · ')[0] ?? '';
  if (!namesRole(words) && namesRole(firstContext)) {
    words = firstContext;
    reasons.push('title-from-context');
  }
  const split = splitTitle(clipText(words, MAX_TITLE_CHARS));
  const role = namesRole(split.title);
  reasons.push(role ? 'role-title' : 'no-role-title');
  if (tracking) reasons.push('tracking-link');
  if (isBlockedPostingHost(hostOf(url))) reasons.push('listing-site');

  // A link that shows nothing of a posting is not offered: a mail's other links are its menu.
  if (!ats && !reasons.includes('job-path') && !role) return 'ignored';

  const context = reasons.includes('title-from-context') ? link.context.split(' · ').slice(1).join(' · ') : link.context;
  const company = cleanEmployer(split.company ?? companyFromContext(context) ?? (ats ? tokenName(ats.atsToken) : null));
  const ordered = CANDIDATE_REASONS.filter((r) => reasons.includes(r));
  const descriptionPreview = descriptionPreviewFromMail(mail.text, split.title);
  return {
    key: postingKey(link.url),
    url: withoutMailTokens(link.url),
    title: storableText(split.title),
    company: company && storableText(clipText(company, MAX_COMPANY_CHARS)),
    context: storableText(context),
    ...(descriptionPreview ? { descriptionPreview } : {}),
    confidence: confidenceOf(ordered),
    reasons: ordered,
  };
}

const RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };

/** A title and the "Apply" button of one posting are one candidate: the better reading of the two is kept. */
function better(a: MailCandidate, b: MailCandidate): MailCandidate {
  if (RANK[a.confidence] !== RANK[b.confidence]) return RANK[a.confidence] < RANK[b.confidence] ? a : b;
  const preferred = b.title.length > a.title.length ? b : a;
  const other = preferred === a ? b : a;
  return preferred.descriptionPreview || !other.descriptionPreview ? preferred : { ...preferred, descriptionPreview: other.descriptionPreview };
}

/** The candidates one mail offers, in the order it lists them. */
export function extractCandidates(mail: ParsedMail): MailExtraction {
  const byKey = new Map<string, MailCandidate>();
  let ignored = 0;
  for (const link of mail.links) {
    const weighed = weigh(link, mail);
    if (weighed === 'ignored') {
      ignored++;
      continue;
    }
    const seen = byKey.get(weighed.key);
    byKey.set(weighed.key, seen ? better(seen, weighed) : weighed);
  }
  const all = [...byKey.values()];
  return { candidates: all.slice(0, MAX_CANDIDATES), ignored, over: Math.max(0, all.length - MAX_CANDIDATES) };
}

/** Whether the review page ticks it to begin with: the person unticks, or ticks a low one, before anything is stored. */
export const pickedByDefault = (candidate: MailCandidate): boolean => candidate.confidence !== 'low';

/** A candidate's job id: the link's key, so the same posting from two mails is one job. */
/** One posting, one key: a link that names its posting by id keeps that alone, so the next alert about it finds the same job. */
function postingKey(url: string): string {
  return normalizeUrlKey(withoutMailTokens(url)) ?? url;
}

export const mailJobId = (key: string): string => `eml:${hashShortId(key)}`;

const MAX_DESCRIPTION_CHARS = 4_000;

/**
 * A picked candidate as the job the pipeline stores, with the title and the
 * company as the person left them. Hand-picked, as a paste is: no search's
 * base filter turns it away. Undated: the mail's date is when it was sent,
 * not when the posting was published.
 */
export function candidateJob(
  pick: { key: string; url: string; title: string; company: string | null; context: string; descriptionPreview?: string },
  mail: { subject: string; sender: string | null; date: Date | null },
  companyId: number,
  now: Date,
): NormalizedJob {
  const lines = [
    pick.context,
    pick.descriptionPreview ? `Job description preview:\n${pick.descriptionPreview}` : '',
    // Field names in English, as every stored description carries them: data, not interface.
    mail.subject ? `Email subject: ${mail.subject}` : '',
    mail.sender ? `Email from: ${mail.sender}` : '',
  ].filter((line) => line.length > 0);
  const sent = mail.date && mail.date.getTime() <= now.getTime() ? mail.date : now;
  return {
    companyId,
    externalId: mailJobId(pick.key),
    title: clipText(pick.title, MAX_TITLE_CHARS),
    url: pick.url,
    location: '',
    description: storableText(clipText([pick.title, ...lines].join('\n\n'), MAX_DESCRIPTION_CHARS)),
    postedAt: sent,
    undated: true,
    employer: cleanEmployer(pick.company),
    handPicked: true,
  };
}
