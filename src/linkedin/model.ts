import { createHash } from 'node:crypto';
import { z } from 'zod';
import { usableAsResumeFact, type EvidenceLevel, type ItemKind, type ItemStatus } from '../career/model';
import type { Metric } from '../claims/model';
import { employerKey } from '../employer';
import { pdfToText } from '../resume/pdf-text';

/*
 * LinkedIn Profile Health Score — Pure, 100% Deterministic Engine:
 * - Component A: LinkedIn PDF / Text Parser (`parseLinkedInProfile`)
 * - Component B: Deterministic 6-Dimension Scoring Engine (`scoreLinkedInProfile`)
 * - Component C: Career Master Reconciler (`queryCareerMaster`, `reconcileWithCareerMaster`)
 * - Component D: Version History Delta Calculator (`computeScanDelta`)
 * - Component E: Grounded Anti-AI-Slop Template & Prompt Guardrails (`draftGroundedHeadlineAndAbout`)
 *
 * ZERO LLM calls and ZERO network requests occur during parsing, scoring, or reconciliation.
 */

export const DIMENSION_KEYS = [
  'experience',
  'headline',
  'about',
  'skills',
  'consistency',
  'completeness',
] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

export const DIMENSION_MAX: Record<DimensionKey, number> = {
  experience: 25,
  headline: 15,
  about: 15,
  skills: 15,
  consistency: 15,
  completeness: 15,
};

export interface DimensionScore {
  key: DimensionKey;
  score: number;
  maxScore: number;
  deducted: number;
}

export interface CareerMasterReference {
  achievementId: string;
  verifiedText: string;
  evidenceSource: string;
}

export interface Issue {
  id: string;
  dimension: DimensionKey;
  description: string;
  pointsDeducted: number;
  sectionContext: string;
  companyOrSection?: string;
  suggestedFix?: string;
  careerMasterReference?: CareerMasterReference;
}

export interface ScoreBreakdown {
  totalScore: number;
  dimensions: {
    experience: DimensionScore;
    headline: DimensionScore;
    about: DimensionScore;
    skills: DimensionScore;
    consistency: DimensionScore;
    completeness: DimensionScore;
  };
  issues: Issue[];
}

export interface LinkedInExperienceEntry {
  company: string;
  title: string;
  dateRange: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  location: string | null;
  description: string;
  bullets: string[];
}

export interface LinkedInEducationEntry {
  institution: string;
  degree: string;
  dateRange: string;
}

export interface ParsedLinkedInProfile {
  name: string;
  headline: string;
  location: string | null;
  about: string;
  experience: LinkedInExperienceEntry[];
  skills: string[];
  education: LinkedInEducationEntry[];
  certifications: string[];
  links: string[];
}

export interface CareerMasterCandidateItem {
  id: number | string;
  sourceId?: number;
  kind: ItemKind | string;
  text: string;
  evidenceLevel: EvidenceLevel;
  status: ItemStatus;
  employer: string | null;
  role: string | null;
  startDate: string | null;
  endDate: string | null;
  metrics?: Metric[];
  skills?: string[];
  sourceName?: string | null;
}

export interface CareerMasterQueryInput {
  entity?: string | null;
  status?: 'VERIFIED' | 'ALL';
  hasMetrics?: boolean;
}

export interface ScanDelta {
  previousVersion: number;
  currentVersion: number;
  scoreDelta: number;
  dimensionDeltas: Record<DimensionKey, number>;
  resolvedIssues: Issue[];
  newIssues: Issue[];
}

export const DraftFieldsSchema = z.object({
  headline: z.string().trim().min(1).max(500),
  about: z.string().trim().min(1).max(4000),
});
export type LinkedInDraftFields = z.infer<typeof DraftFieldsSchema>;

export function hashLinkedInInput(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex');
}

export async function extractLinkedInPdfText(bytes: Buffer): Promise<string> {
  return pdfToText(bytes);
}

// --- Regex patterns for deterministic parsing & scoring ---

const QUANTITATIVE_RE =
  /(?:\b\d+(?:\.\d+)?\s*%|[$\u20ac\u00a3\u20aa]\s*\d+(?:[.,]\d+)?(?:\s*[kKmMbB])?|\b\d+(?:[.,]\d+)?\s*(?:USD|EUR|GBP|ILS|NIS|ש"ח|דולר|אלף|מיליון)\b|\b\d+(?:\.\d+)?x\b|(?:team of|led|managed|mentored|built a team of|צוות של|ניהול של)\s+\d+|\b\d+(?:[.,]\d+)?\s*[kKmMbB]\b|\b\d{1,3}(?:,\d{3})+\b|\b\d+\+?\s*(?:users|customers|clients|engineers|developers|Analysts|PMs|products|services|microservices|pipelines|markets|countries|enterprise|deployments|arr|mrr|dau|mau|sla|rps|qps|ms|לקוחות|משתמשים|מפתחים|מוצרים|מערכות|פרויקטים)\b)/i;

const PASSIVE_DUTY_RE =
  /\b(?:responsible for|in charge of|tasked with|managed daily|handled daily|duties included|worked on|helped with|assisted in|participated in|involved in|day-to-day|אחראי על|אחראית על|ניהול שוטף|עבודה על|סיוע ב|השתתפות ב)\b/i;

const OUTCOME_VERB_RE =
  /\b(?:increased|reduced|decreased|launched|built|delivered|saved|grew|improved|cut|drove|achieved|accelerated|scaled|designed|architected|shipped|automated|migrated|generated|boosted|spearheaded|doubled|tripled|transformed|שיפר|שיפרה|הוביל|הובילה|השיק|השיקה|חסך|חסכה|הגדיל|הגדילה|בנה|בנתה|פיתח|פיתחה|קידם|הקים|הקימה)\b/i;

const BUZZWORD_RE =
  /\b(?:visionary|guru|ninja|rockstar|rock star|wizard|thought leader|evangelist|synergy|go-getter|trailblazer|world-class|maverick|קוסם|גורו|נינג'ה)\b/i;

const HEADLINE_ONLY_EMPLOYER_RE =
  /^[^|•\-–—,:]{2,45}\s+(?:at|@|ב-|ב)\s+[^|•\-–—,:]{2,45}$/i;

const ROLE_KEYWORDS_RE =
  /\b(?:engineer|developer|architect|manager|management|product|designer|scientist|analyst|director|vp|vice president|head of|lead|leads|leader|leadership|executive|chief|cto|cpo|ceo|founder|consultant|researcher|specialist|administrator|devops|sre|security|qa|automation|full[- ]?stack|backend|front[- ]?end|mobile|data|ai|ml|מפתח|מהנדס|מנהל|מוצר|דאטה|אנליסט|ארכיטקט|ראש צוות|סמנכ"ל|חוקר|מעצב|אבטחת מידע)\b/i;

const SENIORITY_KEYWORDS_RE =
  /\b(?:senior|sr\.?|staff|principal|lead|leads|leader|leadership|executive|team lead|tech lead|head|director|vp|vice president|chief|c-level|c-suite|founder|co-founder|fellow|distinguished|group|אלוף|בכיר|בכירה|ראש צוות|מוביל|מובילה|מנהל מחלקה|סמנכ"ל|דירקטור)\b/i;

const DOMAIN_KEYWORDS_RE =
  /\b(?:fintech|saas|b2b|b2c|ai|ml|llm|genai|cloud|cyber|security|payments|ecommerce|e-commerce|healthtech|edtech|adtech|martech|devtools|platform|infrastructure|data|analytics|growth|mobile|enterprise|distributed|microservices|kubernetes|aws|gcp|azure|react|node|python|typescript|go|rust|java|sql|discovery|plg|פינטק|סייבר|ענן|בינה מלאכותית|דאטה|תשלומים|אנטרפרייז)\b/i;

const GENERIC_HOOK_RE =
  /^(?:\s*(?:welcome to my profile|hi[,!.\s]+i['’]?m|hello[,!.\s]+my name is|hey there|experienced professional with a demonstrated history|passionate about building|results-driven professional|looking for my next|open to new opportunities|ברוכים הבאים לפרופיל|שלום,?\s*אני|מחפש את האתגר הבא))/i;

const CTA_RE =
  /(?:\b(?:reach out|contact me|feel free to connect|let['’]?s connect|let['’]?s talk|message me|dm me|ping me|email me|open to discussing|get in touch|write to me)\b|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|צור קשר|מוזמנים לפנות|דברו איתי|אפשר לפנות|זמין לשיחה|מוזמנות לפנות)/i;

const MODERN_SKILL_RE =
  /\b(?:ai|artificial intelligence|machine learning|ml|llm|genai|generative ai|prompt|rag|agents|sql|python|typescript|react|node\.?js|go|golang|rust|kubernetes|k8s|docker|aws|gcp|azure|terraform|graphql|postgres|postgresql|kafka|spark|snowflake|bigquery|dbt|airflow|datadog|amplitude|mixpanel|figma|product discovery|product strategy|ai product|a\/b testing|experimentation|ci\/cd|microservices|system design|distributed systems|cybersecurity|zero trust|finops|בינה מלאכותית|למידת מכונה|דאטה|ענן|סייבר|ארכיטקטורה)\b/i;

const DATE_RANGE_LINE_RE =
  /(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)\s+\d{4}|\b(?:19|20)\d{2})\s*(?:[-–—]|to|עד)\s*(?:Present|Current|Now|היום|כיום|(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)\s+)?(?:19|20)\d{2})/i;

const URL_RE = /https?:\/\/[^\s)>\]]+|\b(?:github\.com|gitlab\.com|medium\.com|substack\.com|behance\.net|dribbble\.com|notion\.so)\/[^\s)>\]]+/gi;

const LOCATION_HINT_RE =
  /\b(?:Israel|Tel Aviv|Jerusalem|Haifa|Herzliya|Raanana|Ramat Gan|Petah Tikva|Netanya|United States|USA|New York|San Francisco|California|London|United Kingdom|UK|Germany|Berlin|Canada|Toronto|Remote|Hybrid|Metropolitan Area|Bay Area|District|ישראל|תל אביב|ירושלים|חיפה|הרצליה|רמת גן|רעננה|מרכז)\b/i;

const SECTION_HEADERS: Record<
  'contact' | 'topSkills' | 'skills' | 'certifications' | 'summary' | 'experience' | 'education' | 'languages' | 'honors',
  RegExp
> = {
  contact: /^(?:Contact|פרטי קשר|יצירת קשר)$/i,
  topSkills: /^(?:Top Skills|כישורים מובילים|מיומנויות מובילות)$/i,
  skills: /^(?:Skills|Technical Skills|Core Skills|כישורים|מיומנויות|טכנולוגיות)$/i,
  certifications: /^(?:Certifications|Licenses & Certifications|רישיונות והסמכות|הסמכות)$/i,
  summary: /^(?:Summary|About|Profile Summary|אודות|תקציר)$/i,
  experience: /^(?:Experience|Work Experience|Professional Experience|ניסיון|ניסיון תעסוקתי)$/i,
  education: /^(?:Education|השכלה|לימודים)$/i,
  languages: /^(?:Languages|שפות)$/i,
  honors: /^(?:Honors-Awards|Honors & Awards|Publications|Patents|Projects|פרסים והוקרה|פרויקטים)$/i,
};

function detectSectionHeader(line: string): keyof typeof SECTION_HEADERS | null {
  const cleaned = line.replace(/^[:#*\-\s]+|[:#*\-\s]+$/g, '').trim();
  if (!cleaned || cleaned.length > 42) return null;
  for (const [key, re] of Object.entries(SECTION_HEADERS) as [keyof typeof SECTION_HEADERS, RegExp][]) {
    if (re.test(cleaned)) return key;
  }
  return null;
}

function extractYears(dateRange: string): { startYear: number | null; endYear: number | null; isCurrent: boolean } {
  const years = [...dateRange.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => Number(m[1]));
  const isCurrent = /\b(?:present|current|now)\b|היום|כיום/i.test(dateRange);
  const startYear = years[0] ?? null;
  const endYear = isCurrent ? new Date().getFullYear() : (years[1] ?? years[0] ?? null);
  return { startYear, endYear, isCurrent };
}

function parseExperienceBlock(lines: string[]): LinkedInExperienceEntry[] {
  const cleaned = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^Page\s+\d+\s+of\s+\d+$/i.test(l));
  if (cleaned.length === 0) return [];

  const dateIndices: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (DATE_RANGE_LINE_RE.test(cleaned[i]!)) {
      dateIndices.push(i);
    }
  }

  // Fallback when experience bullets have "Title at Company" or "Company - Title" without standard dates
  if (dateIndices.length === 0) {
    const entries: LinkedInExperienceEntry[] = [];
    let current: LinkedInExperienceEntry | null = null;
    for (const line of cleaned) {
      const roleAtCompany = /^([^•\-*]{2,60}?)\s+(?:at|@|—|–|-|,)\s+([^•\-*]{2,60})$/i.exec(line);
      if (roleAtCompany && !line.startsWith('-') && !line.startsWith('•') && line.length < 100) {
        if (current) entries.push(current);
        current = {
          title: roleAtCompany[1]!.trim(),
          company: roleAtCompany[2]!.trim(),
          dateRange: '',
          startYear: null,
          endYear: null,
          isCurrent: false,
          location: null,
          description: '',
          bullets: [],
        };
      } else if (current) {
        const bullet = line.replace(/^[•\-*]\s*/, '').trim();
        if (bullet) {
          current.bullets.push(bullet);
          current.description = current.bullets.join('\n');
        }
      }
    }
    if (current) entries.push(current);
    return entries;
  }

  const entries: LinkedInExperienceEntry[] = [];
  for (let idx = 0; idx < dateIndices.length; idx++) {
    const dateLineIdx = dateIndices[idx]!;
    const dateLine = cleaned[dateLineIdx]!;
    const { startYear, endYear, isCurrent } = extractYears(dateLine);

    // In LinkedIn PDF: Company is 2 lines above date, Title is 1 line above date (or "Title at Company" on 1 line above)
    const prev1 = dateLineIdx >= 1 ? cleaned[dateLineIdx - 1]! : '';
    const prev2 = dateLineIdx >= 2 && (idx === 0 || dateLineIdx - 2 > dateIndices[idx - 1]!) ? cleaned[dateLineIdx - 2]! : '';

    let company = '';
    let title = '';

    const inlineAt = /^(.+?)\s+(?:at|@|ב-)\s+(.+)$/i.exec(prev1);
    if (inlineAt) {
      title = inlineAt[1]!.trim();
      company = inlineAt[2]!.trim();
    } else if (prev2 && prev2.length <= 70 && !/[.!?]$/.test(prev2) && !prev2.startsWith('•') && !prev2.startsWith('-')) {
      company = prev2;
      title = prev1;
    } else {
      title = prev1 || 'Role';
      company = prev2 || 'Company';
    }

    // Determine where this role's description ends (just before the header of the next role)
    const nextDateIdx = dateIndices[idx + 1] ?? cleaned.length;
    let endBodyIdx = nextDateIdx;
    if (idx + 1 < dateIndices.length) {
      const lookback1 = cleaned[nextDateIdx - 1] ?? '';
      const lookback2 = cleaned[nextDateIdx - 2] ?? '';
      if (/\b\d+\s+(?:year|yr|month|mo)s?\b/i.test(lookback1)) {
        // Multi-role tenure line under company name
        endBodyIdx = Math.max(dateLineIdx + 1, nextDateIdx - 3);
      } else if (
        lookback2 &&
        lookback2.length <= 70 &&
        !/[.!?]$/.test(lookback2) &&
        !lookback2.startsWith('•') &&
        !lookback2.startsWith('-')
      ) {
        endBodyIdx = Math.max(dateLineIdx + 1, nextDateIdx - 2);
      } else {
        endBodyIdx = Math.max(dateLineIdx + 1, nextDateIdx - 1);
      }
    }

    let bodyStartIdx = dateLineIdx + 1;
    let roleLocation: string | null = null;
    if (
      bodyStartIdx < endBodyIdx &&
      cleaned[bodyStartIdx]!.length <= 65 &&
      LOCATION_HINT_RE.test(cleaned[bodyStartIdx]!) &&
      !QUANTITATIVE_RE.test(cleaned[bodyStartIdx]!)
    ) {
      roleLocation = cleaned[bodyStartIdx]!;
      bodyStartIdx++;
    }

    const bodyLines = cleaned.slice(bodyStartIdx, endBodyIdx);
    const bullets = bodyLines
      .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
      .filter((l) => l.length > 0 && !/^\d+\s+(?:years?|months?)/i.test(l));

    entries.push({
      company: company.replace(/^[•\-*]\s*/, '').trim(),
      title: title.replace(/^[•\-*]\s*/, '').trim(),
      dateRange: dateLine,
      startYear,
      endYear,
      isCurrent,
      location: roleLocation,
      description: bullets.join('\n'),
      bullets,
    });
  }

  return entries;
}

function parseEducationBlock(lines: string[]): LinkedInEducationEntry[] {
  const cleaned = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^Page\s+\d+\s+of\s+\d+$/i.test(l));
  if (cleaned.length === 0) return [];

  const entries: LinkedInEducationEntry[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const institution = cleaned[i]!;
    const next1 = cleaned[i + 1] ?? '';
    const next2 = cleaned[i + 2] ?? '';
    if (/\b(?:19|20)\d{2}\b/.test(next1)) {
      entries.push({ institution, degree: next1, dateRange: next1 });
      i += 2;
    } else if (/\b(?:19|20)\d{2}\b/.test(next2)) {
      entries.push({ institution, degree: next1, dateRange: next2 });
      i += 3;
    } else {
      entries.push({ institution, degree: next1, dateRange: '' });
      i += next1 ? 2 : 1;
    }
  }
  return entries;
}

export const CSV_FILE_SEPARATOR = '\n---CSV_FILE---\n';

/**
 * RFC-4180 CSV parser supporting quoted fields, escaped quotes (`""`), and
 * multiline fields. Returns rows keyed by lowercase trimmed header name.
 */
function parseCsvRows(csvText: string): { headers: string[]; rows: Record<string, string>[] } {
  const text = csvText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }

  if (records.length === 0) return { headers: [], rows: [] };
  const headers = records[0]!.map((h) => h.toLowerCase().trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < records.length; r++) {
    const vals = records[r]!;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c]!;
      if (key) obj[key] = vals[c] ?? '';
    }
    rows.push(obj);
  }
  return { headers, rows };
}

const LINKEDIN_CSV_HEADER_SETS: readonly (readonly string[])[] = [
  ['first name', 'last name', 'headline', 'summary'],
  ['headline', 'summary', 'industry', 'geo location'],
  ['company name', 'title', 'started on'],
  ['school name', 'degree name'],
];

export function isLinkedInCsv(rawText: string): boolean {
  const firstChunk = rawText.split(CSV_FILE_SEPARATOR)[0] ?? rawText;
  const firstLine = (firstChunk.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '').toLowerCase();
  if (!firstLine.includes(',')) return false;
  const cols = firstLine.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
  if (cols.length === 1 && cols[0] === 'name') return true;
  return LINKEDIN_CSV_HEADER_SETS.some((req) => req.every((k) => cols.includes(k)));
}

function parseWebsitesCell(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const cleaned = raw.replace(/^\[|\]$/g, '');
  const urls = new Set<string>();
  for (const m of cleaned.matchAll(/https?:\/\/[^\s,\]]+/gi)) {
    urls.add(m[0].replace(/[.,;\]]+$/, ''));
  }
  return [...urls];
}

function extractInlineSkillsFromProfile(headline: string, summary: string, industry: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const clean = s.replace(/^[•\-*|\s]+|[•\-*|\s.]+$/g, '').trim();
    if (!clean || clean.length < 2 || clean.length > 50) return;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      found.push(clean);
    }
  };

  // Pipe-separated segments in Headline (after the first role/lead segment)
  const segments = headline.split('|').map((s) => s.trim()).filter(Boolean);
  for (let i = 1; i < segments.length; i++) {
    for (const sub of segments[i]!.split(/[,;/]/)) {
      add(sub);
    }
  }
  if (industry) add(industry);

  // Also scan Summary for domain & technical keywords
  const summarySkillPatterns = [
    /\b(?:FinTech|E-commerce|SaaS|Cloud|B2B|B2C|B2B2C|Agile|User Experience|UX|Product Strategy|Product Management|Cross-functional Leadership|Data|AI|Machine Learning|SQL|Python)\b/gi,
  ];
  for (const re of summarySkillPatterns) {
    for (const m of summary.matchAll(re)) {
      add(m[0]);
    }
  }
  return found;
}

/**
 * Parses one or more LinkedIn Data Export CSV files (`Profile.csv`, `Positions.csv`,
 * `Skills.csv`, `Education.csv`, `Certifications.csv`) into a privacy-safe
 * `ParsedLinkedInProfile` (personal PII fields such as First Name, Last Name,
 * Birth Date, Address, Zip Code, Instant Messengers are never retained).
 */
function parseLinkedInCsv(rawText: string): ParsedLinkedInProfile {
  const chunks = rawText
    .split(CSV_FILE_SEPARATOR)
    .map((c) => c.trim())
    .filter(Boolean);

  let headline = '';
  let location: string | null = null;
  let about = '';
  let industry = '';
  const experience: LinkedInExperienceEntry[] = [];
  const skills: string[] = [];
  const seenSkills = new Set<string>();
  const education: LinkedInEducationEntry[] = [];
  const certifications: string[] = [];
  const links = new Set<string>();

  const pushSkill = (s: string) => {
    const trimmed = s.trim();
    if (!trimmed || trimmed.length > 60) return;
    const k = trimmed.toLowerCase();
    if (!seenSkills.has(k)) {
      seenSkills.add(k);
      skills.push(trimmed);
    }
  };

  for (const chunk of chunks) {
    const { headers, rows } = parseCsvRows(chunk);
    if (headers.length === 0 || rows.length === 0) continue;
    const hSet = new Set(headers);

    // 1. Profile.csv (First Name, Last Name, Maiden Name, Address, Birth Date, Headline, Summary, Industry, Zip Code, Geo Location, Twitter Handles, Websites, Instant Messengers)
    if (hSet.has('headline') && hSet.has('summary')) {
      const row = rows[0]!;
      // Intentionally ignore First Name, Last Name, Maiden Name, Birth Date, Address, Zip Code, Twitter Handles, Instant Messengers (privacy-first)
      headline = row['headline'] ?? headline;
      about = row['summary'] ?? about;
      industry = row['industry'] ?? industry;
      const geo = row['geo location'] ?? '';
      if (geo) location = geo;
      for (const u of parseWebsitesCell(row['websites'] ?? '')) {
        links.add(u);
      }
      for (const m of about.matchAll(URL_RE)) {
        const u = m[0].replace(/[.,;]+$/, '');
        if (!/linkedin\.com\/in\//i.test(u)) links.add(u);
      }
      continue;
    }

    // 2. Positions.csv (Company Name, Title, Description, Location, Started On, Finished On)
    if (hSet.has('company name') && hSet.has('title')) {
      for (const row of rows) {
        const company = row['company name'] ?? '';
        const title = row['title'] ?? '';
        if (!company && !title) continue;
        const started = row['started on'] ?? '';
        const finished = row['finished on'] ?? '';
        const dateRange = started ? `${started} - ${finished || 'Present'}` : '';
        const { startYear, endYear, isCurrent } = extractYears(dateRange);
        const desc = row['description'] ?? '';
        const bullets = desc
          .split(/\r?\n/)
          .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
          .filter(Boolean);
        experience.push({
          company,
          title,
          dateRange,
          startYear,
          endYear,
          isCurrent,
          location: row['location'] || null,
          description: desc,
          bullets,
        });
      }
      continue;
    }

    // 3. Education.csv (School Name, Degree Name, Start Date, End Date, Notes)
    if (hSet.has('school name')) {
      for (const row of rows) {
        const institution = row['school name'] ?? '';
        const degree = row['degree name'] ?? row['notes'] ?? '';
        const start = row['start date'] ?? '';
        const end = row['end date'] ?? '';
        const dateRange = [start, end].filter(Boolean).join(' - ');
        if (institution || degree) {
          education.push({ institution, degree, dateRange });
        }
      }
      continue;
    }

    // 4. Certifications.csv (Name, Authority, Started On, Finished On, Url)
    if (hSet.has('name') && hSet.has('authority')) {
      for (const row of rows) {
        const certName = row['name'] ?? '';
        if (certName) certifications.push(certName);
        for (const u of parseWebsitesCell(row['url'] ?? '')) {
          links.add(u);
        }
      }
      continue;
    }

    // 5. Skills.csv (Name)
    if (hSet.has('name')) {
      for (const row of rows) {
        if (row['name']) pushSkill(row['name']);
      }
    }
  }

  // If Skills.csv was not provided alongside Profile.csv, derive domain & technical skills from Headline / Summary / Industry
  if (skills.length === 0 && (headline || about || industry)) {
    for (const s of extractInlineSkillsFromProfile(headline, about, industry)) {
      pushSkill(s);
    }
  }

  // If Positions.csv was not provided alongside Profile.csv, synthesize a role entry from Headline + Summary so Experience can be evaluated
  if (experience.length === 0 && (headline || about)) {
    const firstSeg = headline.split('|')[0]?.trim() || 'Executive / Lead';
    experience.push({
      company: industry || 'Profile Summary',
      title: firstSeg,
      dateRange: 'Present',
      startYear: null,
      endYear: new Date().getFullYear(),
      isCurrent: true,
      location,
      description: about,
      bullets: about ? [about] : [],
    });
  }

  return {
    name: '', // Never retain personal name from CSV
    headline,
    location,
    about,
    experience,
    skills,
    education,
    certifications,
    links: [...links],
  };
}

/**
 * Component A: LinkedIn PDF / CSV / Text Parser (`LinkedInParser`).
 * Parses official LinkedIn `Save to PDF` text, LinkedIn Data Export CSV (`Profile.csv`, etc.),
 * or pasted profile text into structured sections. Personal PII (names, birth dates, addresses)
 * is stripped and never stored.
 */
export function parseLinkedInProfile(rawText: string): ParsedLinkedInProfile {
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim();

  if (!normalized) {
    return {
      name: '',
      headline: '',
      location: null,
      about: '',
      experience: [],
      skills: [],
      education: [],
      certifications: [],
      links: [],
    };
  }

  if (isLinkedInCsv(normalized)) {
    return parseLinkedInCsv(normalized);
  }

  const allLinks = [...new Set((normalized.match(URL_RE) ?? []).map((u) => u.replace(/[.,;]+$/, '')))];
  // External proof links (portfolio, GitHub, case studies, blog, company links) or any non-boilerplate URL
  const externalLinks = allLinks.filter((u) => !/linkedin\.com\/in\//i.test(u));

  const lines = normalized.split('\n').map((l) => l.trim());
  const sections: Record<keyof typeof SECTION_HEADERS | 'header', string[]> = {
    header: [],
    contact: [],
    topSkills: [],
    skills: [],
    certifications: [],
    summary: [],
    experience: [],
    education: [],
    languages: [],
    honors: [],
  };

  let currentSection: keyof typeof sections = 'header';
  const inlineSkills: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || /^Page\s+\d+\s+of\s+\d+$/i.test(rawLine)) continue;

    // Handle inline "Headline: ...", "About: ...", "Skills: a, b, c", "Location: ..."
    const inlineHeadline = /^(?:Headline|כותרת)\s*:\s*(.+)$/i.exec(rawLine);
    if (inlineHeadline && currentSection === 'header') {
      sections.header.push(`__HEADLINE__:${inlineHeadline[1]!.trim()}`);
      continue;
    }
    const inlineLocation = /^(?:Location|מיקום)\s*:\s*(.+)$/i.exec(rawLine);
    if (inlineLocation) {
      sections.header.push(`__LOCATION__:${inlineLocation[1]!.trim()}`);
      continue;
    }
    const inlineSkillsMatch = /^(?:Top\s+)?(?:Skills|כישורים|מיומנויות)\s*:\s*(.+)$/i.exec(rawLine);
    if (inlineSkillsMatch) {
      for (const s of inlineSkillsMatch[1]!.split(/[,•|·;]/)) {
        const trimmed = s.trim();
        if (trimmed) inlineSkills.push(trimmed);
      }
      continue;
    }

    const headerKey = detectSectionHeader(rawLine);
    if (headerKey) {
      currentSection = headerKey;
      continue;
    }

    // In LinkedIn's 2-column PDF, the candidate's Name & Headline sometimes sit right after Top Skills / Certifications
    // and right before Summary / Experience.
    sections[currentSection].push(rawLine);
  }

  // Extract Name, Headline, and Location from header (or tail of side-column before Summary/Experience)
  let name = '';
  let headline = '';
  let location: string | null = null;

  const headerCandidates = [...sections.header];
  for (const item of headerCandidates) {
    if (item.startsWith('__HEADLINE__:')) {
      headline = item.slice('__HEADLINE__:'.length).trim();
    } else if (item.startsWith('__LOCATION__:')) {
      location = item.slice('__LOCATION__:'.length).trim();
    }
  }

  const plainHeader = headerCandidates.filter(
    (l) =>
      !l.startsWith('__HEADLINE__:') &&
      !l.startsWith('__LOCATION__:') &&
      !URL_RE.test(l) &&
      !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(l) &&
      !/^\+?[\d\s()-]{7,}$/.test(l) &&
      !/\(LinkedIn\)|\(Mobile\)|\(Work\)/i.test(l),
  );

  // If header was preceded by Contact / Top Skills in LinkedIn PDF export, check tail of topSkills/certifications/contact
  if (plainHeader.length === 0) {
    for (const sideKey of ['certifications', 'languages', 'topSkills', 'contact'] as const) {
      const side = sections[sideKey];
      if (side.length >= 2) {
        const tail = side.slice(-3);
        const locIdx = tail.findIndex((l) => LOCATION_HINT_RE.test(l));
        if (locIdx >= 1) {
          name = tail[0] ?? '';
          headline = tail.slice(1, locIdx).join(' ');
          location = tail[locIdx] ?? null;
          sections[sideKey] = side.slice(0, side.length - tail.length);
          break;
        }
      }
    }
  } else {
    name = plainHeader[0] ?? '';
    const remaining = plainHeader.slice(1);
    const locIdx = remaining.findIndex((l) => LOCATION_HINT_RE.test(l) && l.length <= 65);
    if (locIdx >= 0) {
      if (!location) location = remaining[locIdx]!;
      if (!headline) headline = remaining.slice(0, locIdx).join(' ').trim();
    } else if (!headline && remaining.length > 0) {
      headline = remaining.slice(0, 2).join(' ').trim();
    }
  }

  if (!location) {
    const locLine = lines.find((l) => LOCATION_HINT_RE.test(l) && l.length <= 65);
    if (locLine) location = locLine;
  }

  const about = sections.summary.join('\n').trim();
  const experience = parseExperienceBlock(sections.experience);
  const education = parseEducationBlock(sections.education);

  const rawSkills = [
    ...inlineSkills,
    ...sections.topSkills.flatMap((l) => l.split(/[,•|·;]/)),
    ...sections.skills.flatMap((l) => l.split(/[,•|·;]/)),
  ]
    .map((s) => s.replace(/^[•\-*]\s*/, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 60 && !/^\d+\s+endorsement/i.test(s));

  const seenSkills = new Set<string>();
  const skills: string[] = [];
  for (const s of rawSkills) {
    const k = s.toLowerCase();
    if (!seenSkills.has(k)) {
      seenSkills.add(k);
      skills.push(s);
    }
  }

  const certifications = sections.certifications
    .map((c) => c.replace(/^[•\-*]\s*/, '').trim())
    .filter(Boolean);

  // Also check if links or featured mentions appear in honors/projects/summary
  const featuredMentions = [...sections.honors, ...sections.summary]
    .filter((l) => /\b(?:case study|portfolio|github|publication|patent|featured|demo|slides|article|פרויקט|תיק עבודות|מאמר)\b/i.test(l));
  const links = [...new Set([...externalLinks, ...featuredMentions.slice(0, 3)])];

  return {
    name,
    headline,
    location,
    about,
    experience,
    skills,
    education,
    certifications,
    links,
  };
}

/**
 * Component C helper: Queries verified Career Master records matching an entity (company / section)
 * and optional metrics requirement.
 */
export function queryCareerMaster(
  items: readonly CareerMasterCandidateItem[],
  query: CareerMasterQueryInput,
): CareerMasterCandidateItem[] {
  const entityRaw = (query.entity ?? '').trim();
  const targetKey = employerKey(entityRaw);
  const entityLower = entityRaw.toLowerCase();

  return items.filter((item) => {
    if (query.status === 'VERIFIED' || query.status === undefined) {
      if (!usableAsResumeFact(item)) return false;
    }
    if (entityRaw) {
      const itemEmpKey = item.employer ? employerKey(item.employer) : '';
      const itemEmpLower = (item.employer ?? '').toLowerCase();
      const itemRoleLower = (item.role ?? '').toLowerCase();
      const textLower = item.text.toLowerCase();
      const matchesEntity =
        (targetKey && itemEmpKey && (targetKey === itemEmpKey || itemEmpKey.includes(targetKey) || targetKey.includes(itemEmpKey))) ||
        (entityLower && itemEmpLower.includes(entityLower)) ||
        (entityLower && itemRoleLower.includes(entityLower)) ||
        (entityLower.length >= 3 && textLower.includes(entityLower));
      if (!matchesEntity) return false;
    }
    if (query.hasMetrics) {
      const hasStructuredMetrics = Array.isArray(item.metrics) && item.metrics.length > 0;
      const hasRegexMetrics = QUANTITATIVE_RE.test(item.text);
      if (!hasStructuredMetrics && !hasRegexMetrics) return false;
    }
    return true;
  });
}

function makeDimension(key: DimensionKey, deducted: number): DimensionScore {
  const maxScore = DIMENSION_MAX[key];
  const score = Math.max(0, maxScore - Math.max(0, deducted));
  return {
    key,
    score,
    maxScore,
    deducted: maxScore - score,
  };
}

/**
 * Component B & C: Deterministic 6-Dimension Scoring Engine + Career Master Reconciler.
 * Pure & idempotent: identical inputs ALWAYS produce identical `ScoreBreakdown` outputs.
 */
export function evaluateLinkedInProfile(
  parsed: ParsedLinkedInProfile,
  careerItems: readonly CareerMasterCandidateItem[] = [],
  referenceYear = 2026,
): ScoreBreakdown {
  const issues: Issue[] = [];
  const cutoffYear = referenceYear - 10;

  // --- 1. Experience (Max 25 pts) ---
  let expDeducted = 0;
  const recentRoles = parsed.experience.filter((r) => r.endYear === null || r.endYear >= cutoffYear);
  const rolesToCheck = recentRoles.length > 0 ? recentRoles : parsed.experience;

  if (rolesToCheck.length === 0) {
    expDeducted += 25;
    issues.push({
      id: 'exp-missing-all',
      dimension: 'experience',
      description: 'No experience roles were found in the profile.',
      pointsDeducted: 25,
      sectionContext: 'Experience',
      companyOrSection: '',
      suggestedFix: 'Add your work history from the past 10 years with measurable outcomes per role.',
    });
  } else {
    for (let i = 0; i < rolesToCheck.length; i++) {
      const role = rolesToCheck[i]!;
      const ctx = `Experience: ${role.title || 'Role'} at ${role.company || 'Company'}`;
      const hasQuant = QUANTITATIVE_RE.test(role.description);

      if (!hasQuant) {
        expDeducted += 6;
        issues.push({
          id: `exp-no-quant-${i}-${employerKey(role.company) || i}`,
          dimension: 'experience',
          description: `Role at ${role.company} lacks quantitative results (percentages, revenue/cost impact, scale multipliers, or team/user volume).`,
          pointsDeducted: 6,
          sectionContext: ctx,
          companyOrSection: role.company,
          suggestedFix: `Add at least one concrete metric (e.g., "% improvement", "$ saved/generated", "Nx scale", or "team of N") to ${role.title} at ${role.company}.`,
        });
      }

      const hasPassive = PASSIVE_DUTY_RE.test(role.description);
      const hasOutcomeVerb = OUTCOME_VERB_RE.test(role.description);
      const isDutyOnly =
        role.description.trim().length === 0 ||
        (hasPassive && !hasOutcomeVerb && !hasQuant);

      if (isDutyOnly) {
        expDeducted += 4;
        issues.push({
          id: `exp-passive-duties-${i}-${employerKey(role.company) || i}`,
          dimension: 'experience',
          description: `Description for ${role.title} at ${role.company} reads as a passive list of duties rather than delivered outcomes.`,
          pointsDeducted: 4,
          sectionContext: ctx,
          companyOrSection: role.company,
          suggestedFix: `Rewrite passive duty phrases ("responsible for", "managed daily") into action-and-impact bullets ("Led...", "Reduced...", "Launched...").`,
        });
      }
    }
  }

  // --- 2. Headline (Max 15 pts) ---
  let headlineDeducted = 0;
  const hl = parsed.headline.trim();
  if (!hl) {
    headlineDeducted += 12;
    issues.push({
      id: 'headline-missing',
      dimension: 'headline',
      description: 'Headline is missing or could not be detected.',
      pointsDeducted: 12,
      sectionContext: 'Headline',
      suggestedFix: 'Write a structured headline: [Seniority + Role] | [Domain / Specialty] | [Key Proof / Value].',
    });
  } else {
    const onlyEmployer = HEADLINE_ONLY_EMPLOYER_RE.test(hl);
    const hasRole = ROLE_KEYWORDS_RE.test(hl);
    const hasSeniority = SENIORITY_KEYWORDS_RE.test(hl);
    const hasDomain = DOMAIN_KEYWORDS_RE.test(hl) || /[|•]/.test(hl);

    if (onlyEmployer || !hasRole) {
      headlineDeducted += 8;
      issues.push({
        id: 'headline-employer-only',
        dimension: 'headline',
        description: `Headline ("${hl}") only states role and employer name without value proposition or specialization.`,
        pointsDeducted: 8,
        sectionContext: 'Headline',
        suggestedFix: 'Expand beyond "Role at Company" by adding your core domain, specialization, and seniority level.',
      });
    } else if (!hasSeniority || !hasDomain) {
      headlineDeducted += 4;
      issues.push({
        id: 'headline-lacks-specificity',
        dimension: 'headline',
        description: 'Headline is missing explicit seniority level or domain/industry specificity.',
        pointsDeducted: 4,
        sectionContext: 'Headline',
        suggestedFix: 'Include both your seniority (e.g., Senior, Lead, Staff, Director) and domain focus (e.g., FinTech, B2B SaaS, AI Platform).',
      });
    }

    if (BUZZWORD_RE.test(hl)) {
      headlineDeducted += 3;
      issues.push({
        id: 'headline-buzzwords',
        dimension: 'headline',
        description: 'Headline contains unbacked buzzwords ("Visionary", "Guru", "Ninja", "Rockstar") that weaken credibility.',
        pointsDeducted: 3,
        sectionContext: 'Headline',
        suggestedFix: 'Replace subjective buzzwords with concrete domain expertise and verified scope.',
      });
    }
  }

  // --- 3. About / Summary (Max 15 pts) ---
  let aboutDeducted = 0;
  const aboutText = parsed.about.trim();
  if (aboutText.length < 150) {
    aboutDeducted += 5;
    issues.push({
      id: 'about-too-short',
      dimension: 'about',
      description:
        aboutText.length === 0
          ? 'About / Summary section is completely absent.'
          : `About / Summary section is under 150 characters (${aboutText.length} chars).`,
      pointsDeducted: 5,
      sectionContext: 'About / Summary',
      suggestedFix: 'Write a 150–300 word summary covering your hook, core domain strengths, 2–3 verified wins, and how to reach you.',
    });
  }

  const firstTwoLines = aboutText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ')
    .slice(0, 220);

  const hasGoodHook =
    firstTwoLines.length >= 40 &&
    !GENERIC_HOOK_RE.test(firstTwoLines) &&
    (ROLE_KEYWORDS_RE.test(firstTwoLines) || DOMAIN_KEYWORDS_RE.test(firstTwoLines) || QUANTITATIVE_RE.test(firstTwoLines));

  if (!hasGoodHook) {
    aboutDeducted += 8;
    issues.push({
      id: 'about-weak-hook',
      dimension: 'about',
      description:
        'First 2 lines of About (before LinkedIn\'s "see more" cutoff) do not articulate a clear role and value proposition or use generic filler.',
      pointsDeducted: 8,
      sectionContext: 'About / Summary (First 200 chars)',
      suggestedFix: 'Open your first 2 lines with who you are, the problems you solve, and a signature verified outcome.',
    });
  }

  if (!CTA_RE.test(aboutText)) {
    aboutDeducted += 4;
    issues.push({
      id: 'about-missing-cta',
      dimension: 'about',
      description: 'About section lacks a clear Call-to-Action (CTA) or contact pointer at the end.',
      pointsDeducted: 4,
      sectionContext: 'About / Summary',
      suggestedFix: 'Add a closing line inviting relevant outreach (e.g., "Reach out via LinkedIn message or email at ... to discuss ...").',
    });
  }

  // --- 4. Skills (Max 15 pts) ---
  let skillsDeducted = 0;
  if (parsed.skills.length < 5) {
    skillsDeducted += 6;
    issues.push({
      id: 'skills-fewer-than-5',
      dimension: 'skills',
      description: `Profile lists fewer than 5 skills (found ${parsed.skills.length}).`,
      pointsDeducted: 6,
      sectionContext: 'Skills',
      suggestedFix: 'Add at least 5–15 core domain, technical, and product/engineering skills to improve recruiter search matching.',
    });
  } else if (parsed.skills.length < 10) {
    skillsDeducted += 4;
    issues.push({
      id: 'skills-fewer-than-10',
      dimension: 'skills',
      description: `Skills section has only ${parsed.skills.length} skills; 10+ relevant skills are recommended for search visibility.`,
      pointsDeducted: 4,
      sectionContext: 'Skills',
      suggestedFix: 'Expand your Skills list with verified tools, methodologies, and domain keywords from Career Master.',
    });
  }

  const hasModernSkill = parsed.skills.some((s) => MODERN_SKILL_RE.test(s));
  if (!hasModernSkill) {
    skillsDeducted += 5;
    issues.push({
      id: 'skills-no-modern-ai-tech',
      dimension: 'skills',
      description: 'No modern technical, data, or AI-era skills were detected in the Skills list.',
      pointsDeducted: 5,
      sectionContext: 'Skills',
      suggestedFix: 'Add verified modern skills relevant to your role (e.g., AI Product Lifecycle, LLM/RAG, SQL, Data Analysis, Cloud Architecture).',
    });
  }

  // --- 5. Consistency & Credibility (Max 15 pts) ---
  let consistencyDeducted = 0;
  const verifiedItems = careerItems.filter((item) => usableAsResumeFact(item));

  if (verifiedItems.length > 0) {
    for (let i = 0; i < parsed.experience.length; i++) {
      const exp = parsed.experience[i]!;
      const expKey = employerKey(exp.company);
      if (!expKey) continue;

      const matchingEmployerItems = verifiedItems.filter(
        (item) => item.employer && employerKey(item.employer) === expKey,
      );
      if (matchingEmployerItems.length === 0) continue;

      // Check title / date consistency against verified Career Master records for this employer
      const verifiedRolesWithTitle = matchingEmployerItems.filter((item) => item.role && item.role.trim().length > 0);
      if (verifiedRolesWithTitle.length > 0 && exp.title) {
        const expTitleLower = exp.title.toLowerCase();
        const titleMatchesAny = verifiedRolesWithTitle.some((item) => {
          const rLower = item.role!.toLowerCase();
          return (
            expTitleLower.includes(rLower) ||
            rLower.includes(expTitleLower) ||
            expTitleLower.split(/\s+/).some((w) => w.length >= 4 && rLower.includes(w))
          );
        });
        if (!titleMatchesAny) {
          consistencyDeducted += 7;
          const refItem = verifiedRolesWithTitle[0]!;
          issues.push({
            id: `consistency-title-mismatch-${i}-${expKey}`,
            dimension: 'consistency',
            description: `Title "${exp.title}" at ${exp.company} contradicts verified Career Master role "${refItem.role}".`,
            pointsDeducted: 7,
            sectionContext: `Experience: ${exp.title} at ${exp.company}`,
            companyOrSection: exp.company,
            suggestedFix: `Align your LinkedIn title at ${exp.company} with your verified Career Master record ("${refItem.role}").`,
          });
        }
      }

      // Check date range year consistency if Career Master item has startDate/endDate
      const datedItems = matchingEmployerItems.filter((item) => item.startDate || item.endDate);
      if (datedItems.length > 0 && exp.startYear !== null) {
        const cmStartYears = datedItems
          .map((item) => (item.startDate ? Number(/\b((?:19|20)\d{2})\b/.exec(item.startDate)?.[1]) : NaN))
          .filter((n) => !Number.isNaN(n));
        if (cmStartYears.length > 0 && !cmStartYears.some((y) => Math.abs(y - exp.startYear!) <= 1)) {
          consistencyDeducted += 7;
          issues.push({
            id: `consistency-date-mismatch-${i}-${expKey}`,
            dimension: 'consistency',
            description: `Start year (${exp.startYear}) at ${exp.company} contradicts verified Career Master dates (${cmStartYears.join(', ')}).`,
            pointsDeducted: 7,
            sectionContext: `Experience: ${exp.title} at ${exp.company}`,
            companyOrSection: exp.company,
            suggestedFix: `Verify and align employment dates for ${exp.company} with Career Master (${cmStartYears[0]}).`,
          });
        }
      }

      // Check for unverified numeric claims in LinkedIn role not backed by Career Master for that employer
      const liNumbers = [...exp.description.matchAll(/\b\d+(?:\.\d+)?\s*%|[$\u20ac\u00a3\u20aa]\s*\d+(?:[.,]\d+)?/g)].map((m) =>
        m[0].replace(/\s+/g, ''),
      );
      if (liNumbers.length > 0) {
        const cmCorpus = matchingEmployerItems.map((it) => it.text.replace(/\s+/g, '')).join(' ');
        const hasAnyVerifiedMetric = liNumbers.some((num) => cmCorpus.includes(num));
        if (!hasAnyVerifiedMetric) {
          consistencyDeducted += 5;
          issues.push({
            id: `consistency-unverified-metric-${i}-${expKey}`,
            dimension: 'consistency',
            description: `Role at ${exp.company} states metric(s) (${liNumbers.join(', ')}) not found in verified Career Master records for ${exp.company}.`,
            pointsDeducted: 5,
            sectionContext: `Experience: ${exp.title} at ${exp.company}`,
            companyOrSection: exp.company,
            suggestedFix: `Use only verified metrics from Career Master for ${exp.company}, or confirm the source in Career Master first.`,
          });
        }
      }
    }
  }

  // --- 6. Completeness & Proofs (Max 15 pts) ---
  let completenessDeducted = 0;
  if (!parsed.location) {
    completenessDeducted += 5;
    issues.push({
      id: 'completeness-no-location',
      dimension: 'completeness',
      description: 'Geographic location is missing from the profile header.',
      pointsDeducted: 5,
      sectionContext: 'Completeness & Proofs',
      suggestedFix: 'Set your city/country or metropolitan area in your LinkedIn intro card so location-filtered recruiter searches find you.',
    });
  }

  if (parsed.education.length === 0) {
    completenessDeducted += 5;
    issues.push({
      id: 'completeness-no-education',
      dimension: 'completeness',
      description: 'Education section is missing from the profile.',
      pointsDeducted: 5,
      sectionContext: 'Completeness & Proofs',
      suggestedFix: 'Add your degree(s), academic institution, or formal certifications under Education.',
    });
  }

  if (parsed.links.length === 0) {
    completenessDeducted += 5;
    issues.push({
      id: 'completeness-no-links',
      dimension: 'completeness',
      description: 'No external proof links, portfolio, GitHub, or Featured case studies were detected.',
      pointsDeducted: 5,
      sectionContext: 'Completeness & Proofs',
      suggestedFix: 'Add at least one external link, case study, GitHub repository, or Featured artifact as verifiable proof of work.',
    });
  }

  // --- Component C: Reconcile every penalized issue with Career Master ---
  for (const issue of issues) {
    if (issue.pointsDeducted <= 0) continue;
    const candidates = queryCareerMaster(careerItems, {
      entity: issue.companyOrSection ?? '',
      status: 'VERIFIED',
      hasMetrics: issue.dimension === 'experience' || issue.dimension === 'consistency',
    });
    const fallbackCandidates =
      candidates.length > 0
        ? candidates
        : issue.companyOrSection
          ? queryCareerMaster(careerItems, { entity: issue.companyOrSection, status: 'VERIFIED', hasMetrics: false })
          : queryCareerMaster(careerItems, { status: 'VERIFIED', hasMetrics: true });

    const match = fallbackCandidates[0];
    if (match) {
      const sourceLabel = match.sourceName || (match.sourceId ? `Career Master Source #${match.sourceId}` : 'Career Master');
      issue.careerMasterReference = {
        achievementId: String(match.id),
        verifiedText: match.text,
        evidenceSource: sourceLabel,
      };
      if (issue.companyOrSection) {
        issue.suggestedFix = `For role at ${issue.companyOrSection}, (${-issue.pointsDeducted} pts). Career Master has verified achievement: "${match.text}" [Source: ${sourceLabel}].`;
      } else {
        issue.suggestedFix = `Career Master has verified achievement you can cite here: "${match.text}" [Source: ${sourceLabel}].`;
      }
    }
  }

  // Sort issues strictly descending by pointsDeducted (deterministic tie-break by id)
  issues.sort((a, b) => b.pointsDeducted - a.pointsDeducted || a.id.localeCompare(b.id));

  const dimensions = {
    experience: makeDimension('experience', expDeducted),
    headline: makeDimension('headline', headlineDeducted),
    about: makeDimension('about', aboutDeducted),
    skills: makeDimension('skills', skillsDeducted),
    consistency: makeDimension('consistency', consistencyDeducted),
    completeness: makeDimension('completeness', completenessDeducted),
  };

  const totalScore =
    dimensions.experience.score +
    dimensions.headline.score +
    dimensions.about.score +
    dimensions.skills.score +
    dimensions.consistency.score +
    dimensions.completeness.score;

  return {
    totalScore,
    dimensions,
    issues,
  };
}

/**
 * Component D: Computes score delta and resolved/new issues between two scans.
 */
export function computeScanDelta(
  current: { version: number; totalScore: number; dimensions: ScoreBreakdown['dimensions']; issues: readonly Issue[] },
  previous: { version: number; totalScore: number; dimensions: ScoreBreakdown['dimensions']; issues: readonly Issue[] },
): ScanDelta {
  const prevIds = new Set(previous.issues.map((i) => i.id));
  const currIds = new Set(current.issues.map((i) => i.id));

  const resolvedIssues = previous.issues.filter((i) => !currIds.has(i.id));
  const newIssues = current.issues.filter((i) => !prevIds.has(i.id));

  return {
    previousVersion: previous.version,
    currentVersion: current.version,
    scoreDelta: current.totalScore - previous.totalScore,
    dimensionDeltas: {
      experience: current.dimensions.experience.score - previous.dimensions.experience.score,
      headline: current.dimensions.headline.score - previous.dimensions.headline.score,
      about: current.dimensions.about.score - previous.dimensions.about.score,
      skills: current.dimensions.skills.score - previous.dimensions.skills.score,
      consistency: current.dimensions.consistency.score - previous.dimensions.consistency.score,
      completeness: current.dimensions.completeness.score - previous.dimensions.completeness.score,
    },
    resolvedIssues,
    newIssues,
  };
}

/**
 * Component E (Deterministic Grounded Baseline):
 * Builds an anti-AI-slop Headline & About draft strictly from verified Career Master items,
 * embedding explicit `[Personal Touch: ...]` placeholders so the user adds their authentic voice.
 */
export function draftGroundedHeadlineAndAbout(
  parsed: ParsedLinkedInProfile,
  careerItems: readonly CareerMasterCandidateItem[],
): LinkedInDraftFields {
  const verified = careerItems.filter((item) => usableAsResumeFact(item));
  const withMetrics = verified.filter((item) => (item.metrics && item.metrics.length > 0) || QUANTITATIVE_RE.test(item.text));
  const topWins = (withMetrics.length > 0 ? withMetrics : verified).slice(0, 3);

  const latestRole =
    parsed.experience[0]?.title ||
    verified.find((i) => i.role)?.role ||
    'Senior Professional';
  const latestCompany =
    parsed.experience[0]?.company ||
    verified.find((i) => i.employer)?.employer ||
    '';

  const topSkills = parsed.skills.slice(0, 3).join(' · ') || '[Personal Touch: 2-3 core domain specialties]';
  const winSnippet = topWins[0]?.text
    ? topWins[0].text.slice(0, 90).replace(/\.$/, '')
    : '[Personal Touch: signature measurable outcome]';

  const headline = `${latestRole}${latestCompany ? ` (${latestCompany})` : ''} | ${topSkills} | ${winSnippet}`;

  const winsBullets =
    topWins.length > 0
      ? topWins
          .map((w) => {
            const where = [w.role, w.employer].filter(Boolean).join(' at ');
            return `• ${where ? `${where}: ` : ''}${w.text}`;
          })
          .join('\n')
      : '• [Personal Touch: Add 2-3 verified achievements with concrete metrics from Career Master]';

  const about = [
    `${latestRole} focused on ${topSkills} — delivering measurable outcomes across product, engineering, and business execution.`,
    '',
    '[Personal Touch: Mention the specific engineering/product principle or customer problem you care about most in 1-2 sentences.]',
    '',
    'Selected verified outcomes (from Career Master):',
    winsBullets,
    '',
    `Core areas: ${parsed.skills.slice(0, 8).join(', ') || '[Personal Touch: List your core technical and domain skills]'}.`,
    '',
    'Open to connecting on senior roles, architecture/product challenges, or advisory — reach out via LinkedIn message or [Personal Touch: add your preferred email / contact link].',
  ].join('\n');

  return { headline, about };
}
