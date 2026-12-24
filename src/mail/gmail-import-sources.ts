import type { MailLink, ParsedMail } from './eml';

/*
 * Dedicated parsers for the three boards the allowlist can name: LinkedIn,
 * Indeed and Himalayas. Each one reads one fixed line layout and one canonical
 * link form. Anything else is PARSER_UNSUPPORTED (the message is not read for
 * postings) or a link that is not canonical (the posting stays in preview).
 *
 * The layouts below are the contract this version expects, written from the
 * synthetic fixtures in the tests. They are not verified against any real
 * sender's mail: before any live dry run, the owner confirms them against the
 * real alerts and bumps SOURCE_PARSER_VERSION if they differ. No AI is used.
 * A generic parser does not exist: no other sender is ever parsed for postings.
 */

/*
 * v2 adds an anchor layout: a board posting whose title is the link's own text
 * and whose employer and location are the words after it. v1 layouts are kept
 * unchanged, so every v1 fixture still parses the same way.
 *
 * v3 reads two measured click-through shapes, each with a hard allowlist of
 * path template and query parameter names. Any other shape stays unsupported.
 * Himalayas has no canonical shape in its live mail, so it yields no postings.
 */
export const SOURCE_PARSER_VERSION = 'gmail-sources-v4';

/** LinkedIn's email form of a job link: /comm/jobs/view/<id>. Only these parameter names were measured. */
const LINKEDIN_COMM_PARAMS = new Set(['eid', 'lipi', 'midSig', 'midToken', 'otpToken', 'refId', 'trackingId', 'trk', 'trkEmail']);
/** Indeed's click-through form: /rc/clk/<segment>?jk=<job key>. The job key is read from the parameter; the link is never followed. */
const INDEED_RC_PARAMS = new Set(['alid', 'bb', 'from', 'jk', 'qd', 'rd', 'tk', 'tmtk']);
const onlyParams = (url: URL, allowed: Set<string>): boolean => [...url.searchParams.keys()].every((k) => allowed.has(k));

const SOURCE_PROVIDERS = ['linkedin', 'indeed', 'himalayas'] as const;
export type SourceProvider = (typeof SOURCE_PROVIDERS)[number];

/**
 * AUTO_IMPORT_READY: sources whose live layout passed the owner-approved check on head 484a4d83 (one message per
 * source, structure only): title, employer, location and canonical URL resolved for every posting, no digest title.
 * Indeed passed. LinkedIn (no canonical URL, no employer) and Himalayas (no posting) did not: they stay PREVIEW_ONLY.
 */
export const AUTO_IMPORT_VERIFIED_SOURCES: readonly SourceProvider[] = ['indeed'];

export function isSourceProvider(value: string): value is SourceProvider {
  return (SOURCE_PROVIDERS as readonly string[]).includes(value);
}

/** One posting as a dedicated parser reads it. `url` is canonical, or null when no trustworthy canonical form exists. */
export interface SourcePosting {
  title: string;
  company: string | null;
  location: string | null;
  url: string | null;
  /** The lines after this posting's own link, up to the next link. Never the rest of the mail. */
  description: string;
}

export type SourceParse = { ok: true; postings: SourcePosting[] } | { ok: false; reason: 'PARSER_UNSUPPORTED' };

interface SourceLayout {
  /** The separator between the company and the location, in the title line. */
  locationSeparator: string;
  /** Hosts a posting link may use. Only these, after canonicalising, identify a posting. */
  hostOk: (host: string) => boolean;
  /** Rebuilds the link from its identity parts only; any other part (redirects, tracking) is dropped. Null when the path is not a posting path. */
  canonical: (url: URL) => string | null;
}

const onDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

const LAYOUTS: Record<SourceProvider, SourceLayout> = {
  linkedin: {
    locationSeparator: ' · ',
    hostOk: (host) => onDomain(host, 'linkedin.com'),
    canonical: (url) => {
      const comm = /^\/comm\/jobs\/view\/(\d{8,20})\/?$/.exec(url.pathname);
      if (comm) return onlyParams(url, LINKEDIN_COMM_PARAMS) ? `https://www.linkedin.com/jobs/view/${comm[1]}` : null;
      const m = /^\/jobs\/view\/(\d{3,20})\/?$/.exec(url.pathname);
      return m ? `https://www.linkedin.com/jobs/view/${m[1]}` : null;
    },
  },
  indeed: {
    locationSeparator: ' - ',
    hostOk: (host) => onDomain(host, 'indeed.com'),
    canonical: (url) => {
      if (/^\/rc\/clk\/[A-Za-z0-9_-]{1,120}$/.test(url.pathname)) {
        if (!onlyParams(url, INDEED_RC_PARAMS) || url.searchParams.getAll('jk').length !== 1) return null;
        const jk = url.searchParams.get('jk') ?? '';
        if (!/^[A-Za-z0-9]{8,40}$/.test(jk)) return null;
        return `https://${url.hostname.toLowerCase()}/viewjob?jk=${jk}`;
      }
      if (url.pathname !== '/viewjob') return null;
      const jk = url.searchParams.get('jk');
      if (!jk || !/^[A-Za-z0-9]{8,40}$/.test(jk)) return null;
      return `https://${url.hostname.toLowerCase()}/viewjob?jk=${jk}`;
    },
  },
  himalayas: {
    locationSeparator: ' | ',
    hostOk: (host) => host === 'himalayas.app' || host === 'www.himalayas.app',
    canonical: (url) => {
      const m = /^\/companies\/([a-z0-9-]{1,80})\/jobs\/([a-z0-9-]{1,120})\/?$/.exec(url.pathname);
      return m ? `https://himalayas.app/companies/${m[1]}/jobs/${m[2]}` : null;
    },
  },
};

/** A link to a job posting of a known board, whatever its form. Used to decide whether a message has postings at all. */
const URL_LINE = /^https?:\/\/\S+$/i;
/** Link paths that send the reader through the sender's own redirect. They can only be tracking, never a canonical posting. */
const TRACKING_PATH = /\/(rc\/clk|comm|redirect|track|click|ls\/click)(\/|$)/i;
/** Anchor texts that are buttons or footer links, never a job title. */
const GENERIC_CTA = /\b(view all|see all|see more|view more|unsubscribe|manage (your )?(alerts|preferences)|privacy|help center|learn more)\b/i;
const MAX_TITLE_CHARS = 150;
const MAX_LOCATION_CHARS = 100;
const MAX_DESCRIPTION_CHARS = 4_000;

/** Canonical link for a source, or null. The caller never follows the link. */
export function canonicalSourceUrl(provider: SourceProvider, raw: string): string | null {
  const trimmed = raw.trim().replace(/[).,;]+$/, '');
  if (trimmed.length === 0 || trimmed.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const layout = LAYOUTS[provider];
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !layout.hostOk(host)) return null;
  return layout.canonical(url);
}

/**
 * Shared validation for every source. Markup and entities are removed first; then anything that still looks like
 * markup, code, a link or an address is refused, as is a sentence where a job title should be. Null means "not a
 * usable value": a title that fails is not a posting, and a company that fails is unresolved, never guessed.
 */
const NOT_TEXT = /[<>{}\\]|https?:\/\/|@/i;
const MAX_TITLE_WORDS = 14;
const MAX_COMPANY_CHARS = 100;
function plainText(raw: string): string {
  return raw.replace(/<[^>]*(>|$)/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}
function cleanTitle(raw: string): string | null {
  const text = plainText(raw);
  if (text.length < 3 || text.length > MAX_TITLE_CHARS || NOT_TEXT.test(text) || /\.\s+\S/.test(text)) return null;
  return text.split(' ').length > MAX_TITLE_WORDS ? null : text;
}
function cleanCompany(raw: string | null): string | null {
  if (raw === null) return null;
  const text = plainText(raw);
  return text.length === 0 || text.length > MAX_COMPANY_CHARS || NOT_TEXT.test(text) || /\.\s+\S/.test(text) ? null : text;
}
function cleanLocation(raw: string | null): string | null {
  if (raw === null) return null;
  const text = plainText(raw);
  return text.length === 0 || text.length > MAX_LOCATION_CHARS || NOT_TEXT.test(text) ? null : text;
}

/** Splits "Title at Company - Location" by the source's layout. Null when the line is not in that layout or the title is not usable. */
function titleLine(provider: SourceProvider, line: string): { title: string; company: string | null; location: string | null } | null {
  const at = line.indexOf(' at ');
  if (at <= 0) return null;
  const title = cleanTitle(line.slice(0, at));
  const rest = line.slice(at + 4).trim();
  if (title === null || rest.length === 0 || URL_LINE.test(line)) return null;
  const parts = rest.split(LAYOUTS[provider].locationSeparator);
  // More than one separator is ambiguous: the company is not trusted, so the employer is unresolved.
  if (parts.length > 2) return { title, company: null, location: null };
  return { title, company: cleanCompany(parts[0]!.trim() || null), location: cleanLocation(parts.length === 2 ? parts[1]!.trim() : null) };
}

/**
 * Reads the postings of one message from a known board. A title line in the
 * layout, followed (after blank lines) by a link, is one posting. A title in the
 * layout with no link, or a link of a different form, is refused by the planner.
 * A message that links to the board but has no line in the layout is unsupported.
 */
export function parseSourceMail(provider: SourceProvider, mail: Pick<ParsedMail, 'text' | 'links'>): SourceParse {
  const lines = mail.text.replace(/\r/g, '').split('\n').map((line) => line.trim());
  const postings: SourcePosting[] = [];
  const boardLinks = lines.filter((line) => URL_LINE.test(line) && LAYOUTS[provider].hostOk(safeHost(line))).length + mail.links.filter((link) => LAYOUTS[provider].hostOk(safeHost(link.url))).length;
  // A posting starts at a title line whose next non-blank line is a link. Its description runs to the next link or the next posting start.
  const linkAfter = (from: number): number => {
    let j = from;
    while (j < lines.length && lines[j] === '') j += 1;
    return j < lines.length && URL_LINE.test(lines[j]!) ? j : -1;
  };
  const startsPosting = (k: number): boolean => titleLine(provider, lines[k]!) !== null && linkAfter(k + 1) !== -1;
  for (let i = 0; i < lines.length; i += 1) {
    const parsed = titleLine(provider, lines[i]!);
    if (!parsed) continue;
    const j = linkAfter(i + 1);
    if (j === -1) continue;
    const description: string[] = [];
    for (let k = j + 1; k < lines.length && !URL_LINE.test(lines[k]!) && !startsPosting(k); k += 1) {
      if (lines[k] !== '') description.push(lines[k]!);
    }
    postings.push({
      ...parsed,
      url: canonicalSourceUrl(provider, lines[j]!),
      description: description.map(plainText).filter((line) => line.length > 0).join('\n').slice(0, MAX_DESCRIPTION_CHARS),
    });
    i = j;
  }
  const seen = new Set(postings.map((p) => p.url).filter((u): u is string => u !== null));
  for (const posting of anchorPostings(provider, mail.links)) {
    if (posting.url !== null && seen.has(posting.url)) continue;
    if (posting.url !== null) seen.add(posting.url);
    postings.push(posting);
  }
  // Himalayas has no canonical shape in its live mail: a message with links but no canonical posting is unsupported, never a guess.
  const himalayasUnresolved = provider === 'himalayas' && postings.length === 0 && mail.links.length > 0;
  if (postings.length === 0 && (boardLinks > 0 || himalayasUnresolved)) return { ok: false, reason: 'PARSER_UNSUPPORTED' };
  return { ok: true, postings };
}

/**
 * Postings from the anchor layout: one board link is one posting, its text is the
 * title, and the words after it name the company and the location in the source's
 * separator. A board link that is neither canonical nor a known tracking path (a
 * footer, a search page) is not a posting. A tracking link stays with url null.
 */
function anchorPostings(provider: SourceProvider, links: readonly Pick<MailLink, 'url' | 'text' | 'context'>[]): SourcePosting[] {
  const layout = LAYOUTS[provider];
  const out: SourcePosting[] = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.url);
    } catch {
      continue;
    }
    if (!layout.hostOk(url.hostname.toLowerCase())) continue;
    const canonical = canonicalSourceUrl(provider, link.url);
    // A LinkedIn link that is not a job identity is never a posting: its tracking and footer links do not count.
    // Other boards keep a tracking link, which the planner refuses for having no canonical link.
    // LinkedIn: only a job-view identity is a posting, even when it is not canonical (the planner refuses it visibly).
    // Other boards keep their tracking links, which the planner refuses for having no canonical link.
    const postingShaped = provider === 'linkedin' ? /^\/(comm\/)?jobs\/view\/\d{3,20}\/?$/.test(url.pathname) : TRACKING_PATH.test(url.pathname);
    if (canonical === null && !postingShaped) continue;
    const title = cleanTitle(link.text);
    if (title === null || GENERIC_CTA.test(title)) continue;
    const { company, location } = anchorEmployer(provider, link.context);
    out.push({ title, company: cleanCompany(company), location: cleanLocation(location), url: canonical, description: plainText(link.context).slice(0, MAX_DESCRIPTION_CHARS) });
  }
  return out;
}

/** The employer and location from the words after a link. Anything ambiguous is null, never guessed. */
function anchorEmployer(provider: SourceProvider, context: string): { company: string | null; location: string | null } {
  const none = { company: null, location: null };
  const separator = LAYOUTS[provider].locationSeparator;
  const segments = context.split(' · ').map((s) => s.trim()).filter((s) => s.length > 0);
  if (segments.length === 0 || segments.length > 2) return none;
  if (segments.length === 2) {
    if (segments[0]!.includes(separator) || segments[0]!.length > MAX_TITLE_CHARS || segments[1]!.length > MAX_LOCATION_CHARS) return none;
    return { company: segments[0]!, location: segments[1]! };
  }
  const parts = segments[0]!.split(separator);
  if (parts.length > 2) return none;
  const company = parts[0]!.trim();
  const location = parts.length === 2 ? parts[1]!.trim() : '';
  if (company.length === 0 || company.length > MAX_TITLE_CHARS) return none;
  if (location.length > MAX_LOCATION_CHARS) return { company, location: null };
  return { company, location: location.length > 0 ? location : null };
}

function safeHost(line: string): string {
  try {
    return new URL(line.replace(/[).,;]+$/, '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}
