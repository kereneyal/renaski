import { askForJson, type JsonAnswer } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import type { AiProviderId } from '../ai-engine';
import { CLAIM_TYPES, type ClaimType } from '../claims/model';
import { readJsonReply } from '../json-reply';
import { debriefLanguage } from './language';
import { deriveFeedbackItems, deriveFollowUpItems, prioritizeFollowUps, recallFollowUpItems, recallStageItems, feedbackLines, followUpLines, groundFeedbackItems, groundFollowUpItems, parseFeedbackItems, parseFollowUpItems, quoteFound, type FeedbackItem, type FollowUpItem } from './structured';
import { claimsReaction, groundSection, hasSpeakerLabels, isPersonalLifeInference, normalizeCompanyName, normalizeCurrentEmployer, ungroundedFiguresInContext, unsupportedConcern, type InterviewContext } from './grounding';
import { diagnosticLogger } from '../logger';
import { config } from '../config';
import { fence, untrustedDirective } from '../prompt-fence';
import { ceilingsText, outputEfficiency, planCount } from './output-plan';
import type { ParseResult } from '../text-utils';

const MAX_SECTION = 4_000;
const MAX_FACT_TEXT = 2_000;
const MAX_FACTS = 12;
const MAX_LIST_ITEMS = 6;
/** Structured follow-ups and feedback: the most the draft holds, the most important first. */
const MAX_ITEMS = 12;
const SECTIONS = ['overview', 'questionsAsked', 'feedback', 'followUps', 'terms'] as const;
type Section = (typeof SECTIONS)[number];

/*
 * The answer's size: four sections, up to twelve facts, and the actionable intelligence brief.
 * Hebrew and Cyrillic take two to three times the tokens per word, so a
 * transcript in those scripts doubles the budget and stretches the clock, as
 * the story pack does (#113).
 */
const ENGLISH_DEBRIEF_TOKENS = 5_000;
const NON_LATIN_FACTOR = 2;
/** Of the letters in the transcript, the share in Hebrew or Cyrillic above which it counts as such. */
const NON_LATIN_SHARE = 0.3;

const SECTION_KEYS: Record<Section, readonly string[]> = {
  overview: ['overview', 'summary'],
  questionsAsked: ['questionsAsked', 'questions_asked', 'questions'],
  feedback: ['feedback'],
  followUps: ['followUps', 'follow_ups', 'followups', 'nextSteps', 'next_steps'],
  terms: ['terms', 'termsAndLogistics', 'terms_and_logistics', 'logistics'],
};
const FACT_KEYS = ['factSuggestions', 'fact_suggestions', 'facts'] as const;

const INSIGHT_LABELS = ['fact', 'inference', 'hypothesis', 'recommendation'] as const;
export type InsightLabel = (typeof INSIGHT_LABELS)[number];

export interface GroundedInsight {
  text: string;
  label: InsightLabel;
  quote?: string;
}

export interface RecruiterSignal {
  topic: string;
  evaluationFocus: string;
  label: InsightLabel;
  quote?: string;
}

export interface PerformanceAnalysis {
  strengths: GroundedInsight[];
  weakExplanations: GroundedInsight[];
  unsupportedClaims: GroundedInsight[];
  missedOpportunities: GroundedInsight[];
}

const HIRING_RISK_CATEGORIES = [
  'experience_relevance',
  'seniority',
  'motivation',
  'domain_gap',
  'communication',
  'other',
] as const;
export type HiringRiskCategory = (typeof HIRING_RISK_CATEGORIES)[number];

export interface HiringRisk {
  category: HiringRiskCategory;
  concern: string;
  label: InsightLabel;
  quote?: string;
}

export interface RecommendedStarStory {
  topic: string;
  why: string;
  existingEvidenceMatch?: string;
}

export interface NextRoundPrep {
  recommendations: GroundedInsight[];
  likelyQuestions: string[];
  recommendedStories: RecommendedStarStory[];
  specificImprovements: string[];
}

export interface InterviewIntelligenceBrief {
  topInsights?: GroundedInsight[];
  recruiterSignals: RecruiterSignal[];
  performance: PerformanceAnalysis;
  hiringRisks: HiringRisk[];
  nextRoundPrep: NextRoundPrep;
}

export interface SpeakAppFactSuggestion {
  type: ClaimType;
  text: string;
  quote: string;
  isEnrichment?: boolean;
  isDuplicate?: boolean;
  existingMatchText?: string;
}

export interface ExistingCareerFact {
  text: string;
  employer?: string | null;
  role?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

export type ExistingFactInput = string | ExistingCareerFact;

export type DebriefWarning = 'no-speaker-labels';

export interface SpeakAppDebriefFields {
  overview: string;
  questionsAsked: string;
  feedback: string;
  followUps: string;
  /** Compensation, equity, notice period, location and travel as spoken: kept for the round, never a claim. */
  terms: string;
  /** Why the draft needs a closer look; empty when nothing. */
  warnings?: DebriefWarning[];
  /** Follow-ups as items (action, owner, date, quote, status); absent on older drafts. */
  followUpItems?: FollowUpItem[];
  /** Feedback as quoted, attributed items; absent on older drafts. */
  feedbackItems?: FeedbackItem[];
  factSuggestions: SpeakAppFactSuggestion[];
  intelligence?: InterviewIntelligenceBrief;
}
export interface SpeakAppDebrief extends SpeakAppDebriefFields { model: string }

/** Why a debrief could not be drafted — no transcript text, ever. */
export type SpeakAppDebriefFailure = 'no-engine' | 'unreadable' | 'cut-off' | 'timeout';
/** A failure names the engine that ran and ended the call as the chain reported it (`tried`, `cutOffEngine`), so a recovery never repeats it. */
export type SpeakAppDebriefResult = { ok: true; debrief: SpeakAppDebrief } | { ok: false; reason: SpeakAppDebriefFailure; tried?: AiProviderId[]; cutOffEngine?: AiProviderId };

export interface DebriefPromptOptions extends InterviewContext {
  /** Pin one engine (a recovery the person asked for): no chain, no fallback behind it. */
  engine?: AiProviderId;
  /**
   * Strict single-attempt mode for a controlled paid test: one request to the named `engine`, no retry,
   * no second parse, no failover. Without `engine` nothing is sent.
   */
  singleAttempt?: boolean;
  /** Opt-in diagnostic, single-attempt mode only: the partial text of a reply cut off at the output limit. Never logged by the app. */
  onPartialReply?: (partial: string, outputTokens: number) => void;
  jobTitle?: string;
  existingFacts?: readonly ExistingFactInput[];
  existingStories?: readonly string[];
}

export interface DebriefTuning {
  timeoutMs: number;
  nonLatinFactor: number;
  nonLatinRole: 'resume' | 'cover';
}

const configuredTuning = (): DebriefTuning => ({
  timeoutMs: config.SPEAKAPP_DEBRIEF_TIMEOUT_MS,
  nonLatinFactor: config.SPEAKAPP_DEBRIEF_NON_LATIN_FACTOR,
  nonLatinRole: config.SPEAKAPP_DEBRIEF_NON_LATIN_ROLE,
});

/** The answer's size, one attempt's clock and the model slot, from the transcript's script and the configured tuning. */
export function debriefBudget(transcript: string, tuning: DebriefTuning = configuredTuning()): { maxTokens: number; timeoutMs: number; role: 'resume' | 'cover' } {
  const letters = transcript.match(/\p{L}/gu)?.length ?? 0;
  const nonLatin = transcript.match(/[֐-׿Ѐ-ӿ]/gu)?.length ?? 0;
  const isNonLatin = letters > 0 && nonLatin / letters >= NON_LATIN_SHARE;
  return {
    maxTokens: ENGLISH_DEBRIEF_TOKENS * (isNonLatin ? NON_LATIN_FACTOR : 1),
    timeoutMs: isNonLatin ? Math.round(tuning.timeoutMs * tuning.nonLatinFactor) : tuning.timeoutMs,
    // A Hebrew draft is written by the stronger slot; English stays on the cheaper one.
    role: isNonLatin ? tuning.nonLatinRole : 'resume',
  };
}

function formatFactPromptLine(f: ExistingFactInput): string {
  if (typeof f === 'string') return `- ${f}`;
  const meta = [
    f.employer ? `[Employer: ${f.employer}]` : '',
    f.role ? `[Role: ${f.role}]` : '',
  ].filter(Boolean).join(' ');
  return `- ${meta ? meta + ' ' : ''}${f.text}`;
}

/** The language and the context both prompts open with: the interview's facts, the person's own facts and stories. */
function promptContext(transcript: string, options?: DebriefPromptOptions): { language: string; contextText: string } {
  const language = debriefLanguage(transcript).name;
  const existingFacts = options?.existingFacts?.slice(0, 20) ?? [];
  const existingStories = options?.existingStories?.slice(0, 10) ?? [];

  const contextBlocks: string[] = [];
  if (options?.jobTitle?.trim()) {
    contextBlocks.push(`Target role: ${options.jobTitle.trim()}`);
  }
  if (options?.companyName?.trim()) contextBlocks.push(`Company (the only correct spelling; the transcript may misspell it): ${options.companyName.trim()}`);
  if (options?.interviewDate && !Number.isNaN(options.interviewDate.getTime())) {
    contextBlocks.push(`Interview date: ${options.interviewDate.toISOString().slice(0, 10)} (for your reference only: never calculate or write calendar dates yourself; write "tomorrow" or "Wednesday" as spoken and the application resolves them)`);
  }
  if (options?.interviewers?.trim()) contextBlocks.push(`Interviewers on record: ${options.interviewers.trim()}`);
  if (options?.employers?.length) contextBlocks.push(`The candidate's own employers (never confuse one with another or with a similar-sounding name): ${[...new Set(options.employers)].slice(0, 12).join(', ')}`);
  if (!hasSpeakerLabels(transcript)) {
    contextBlocks.push('The transcript has NO speaker labels: attribute a statement to the interviewer or to the candidate only when the words make the speaker certain; otherwise write it without a speaker.');
  }
  if (existingFacts.length > 0) {
    contextBlocks.push(
      'Existing Career Master achievements (use for enrichment and duplicate detection):\n' +
      existingFacts.map(formatFactPromptLine).join('\n'),
    );
  }
  if (existingStories.length > 0) {
    contextBlocks.push(
      'Existing STAR stories (use for next round rehearsal recommendations):\n' +
      existingStories.map((s) => `- ${s}`).join('\n'),
    );
  }
  const contextText = contextBlocks.length > 0 ? `${contextBlocks.join('\n\n')}\n\n` : '';

  return { language, contextText };
}

export function buildSpeakAppDebriefPrompt(
  transcript: string,
  options?: DebriefPromptOptions,
): { system: string; user: string } {
  const { language, contextText } = promptContext(transcript, options);
  return {
    system: [
      'You are an expert interview coach and debrief analyst preparing an actionable, evidence-grounded interview debrief.',
      'Use only the transcript. Do not invent interviewer opinions, unstated intent, or facts that lack transcript grounding.',
      ceilingsText(),
      'Core grounding rules:',
      '- In followUpItems, preserve accurate next-step status: clearly distinguish proposed/tentative next steps (e.g. "Proposed interview with hiring manager (pending review)") from confirmed/scheduled rounds. Never state a round is scheduled unless an exact date/time was set.',
      `Write overview, questionsAsked, terms, every item and fact suggestion in ${language}, the language most of the transcript is in. Keep JSON keys in English.`,
      'Return raw JSON with exactly these fields: overview, questionsAsked, terms, followUpItems, feedbackItems, factSuggestions. Do NOT write followUps or feedback: the application builds both from the items. followUpItems and feedbackItems are arrays and are required, empty when nothing is supported.',
      'overview, questionsAsked and terms are each ONE JSON string (never an array or an object); put one point per line, each line starting with "- ".',
      'overview: what was discussed. questionsAsked: questions asked of the candidate. Explicit commitments, requested material and next steps go in followUpItems; explicit reactions or feedback go in feedbackItems.',
      `factSuggestions is an array of at most ${planCount('factSuggestions')} possible facts about the candidate, each an object with:`,
      '- type: one of ' + CLAIM_TYPES.join(', ') + '.',
      '- text: checkable past achievement or technical skill stated by candidate.',
      '- quote: exact verbatim excerpt from transcript supporting text in original language and spelling: never translate, correct or paraphrase a quote.',
      '- isEnrichment: boolean (true if this enriches an existing achievement with new verifiable metrics/details).',
      '- isDuplicate: boolean (true if this exact achievement is already present in Career Master).',
      '- existingMatchText: string or null (the existing achievement it enriches or duplicates).',
      '- Career Master matching rules:',
      '  * If candidate describes the exact same achievement already in Career Master, mark isDuplicate: true and identify existingMatchText.',
      '  * Only mark isEnrichment: true when the statement belongs to the SAME employer, project, and domain as the existing achievement, and adds new verifiable details.',
      '  * NEVER match an achievement to a different employer: what was done at one employer never matches what was done at another.',
      '  * NEVER match across distinct technical projects (e.g., an MCP developer tool must never match a Payments API or Payment Orchestration).',
      '  * If an achievement is novel or uncertain, do NOT mark as enrichment — leave isEnrichment: false.',
      'Dates, years and durations (employment periods, months at a job, meeting lengths) may appear only when the transcript states them; never copy dates or durations from the Career Master list, never attach one employer\'s facts to another, and never estimate a duration.',
      'Spell the company and the candidate\'s employers as given above, not as the transcript misspells them; a name that is not in the context stays as spoken.',
      'terms: ONE string, one point per line starting with "- ": compensation, bonus (including its absence), equity, notice period, location, hybrid and travel, citizenship or work-authorization logistics, and anything else the interviewer or candidate stated about the offer or process logistics. Copy every figure exactly as spoken; if a figure is not spoken, do not write it. These belong in terms and nowhere else.',
      'EXCLUDE from fact suggestions: salary, compensation amounts, equity, bonus, personal life, hobbies, sport, health, marital/family status, children, citizenship, visa, and unsupported claims without candidate quotes. Never derive a hiring risk (such as burnout) from hobbies or private life.',
      'followUpItems: array of { action, owner (who acts, or null), expectedDate (as spoken, or null), quote (exact transcript excerpt), confidence ("confirmed" only for a commitment stated without conditions; "conditional" when it depends on a review or decision; otherwise "uncertain") }.',
      'feedbackItems: array of { text, speaker (the transcript label of who said it, or null when unlabelled), speakerRole ("interviewer"|"candidate"|"unknown"), quote (exact transcript excerpt, at most 15 words) }; only explicit reactions, with the quote that shows them; never attribute a statement to someone who did not say it. Never state what the interviewer felt, concluded or was worried about unless an exact quote says so.',
      'Next steps: never write that the candidate is advancing or has a next round unless the interviewer clearly said so; a proposal pending someone\'s review is "proposed" only. Every follow-up must be something said in the transcript.',
      'Inside a JSON string, write a Hebrew abbreviation mark as ״ (מנכ״ל, דו״ח), never a bare straight double quote.',
      'Use an empty string or empty array when the transcript does not support a section.',
      untrustedDirective(),
    ].join('\n'),
    user: `${contextText}${fence('INTERVIEW TRANSCRIPT', transcript)}\n\nReturn raw JSON only. Write the debrief in ${language}; copy quotes exactly as they are in the transcript.`,
  };
}


/**
 * The interview intelligence on its own: the lists a coach reads after the debrief, asked for only when the
 * person presses the button, with a reply budget of their own (ADR 1062).
 */
export function buildIntelligencePrompt(
  transcript: string,
  options?: DebriefPromptOptions,
): { system: string; user: string } {
  const { language, contextText } = promptContext(transcript, options);
  return {
    system: [
      'You are an expert interview coach and debrief analyst preparing an actionable, evidence-grounded Interview Intelligence Brief.',
      'Use only the transcript. Do not invent interviewer opinions, unstated intent, or facts that lack transcript grounding.',
      ceilingsText('intelligence'),
      'Core grounding rules:',
      '- Every insight must be strictly labeled as "fact", "inference", "hypothesis", or "recommendation":',
      '  * "fact": Direct explicit statement made in the interview (MUST include an exact transcript quote). Never label interviewer opinions, thoughts, or evaluation criteria as "fact".',
      '  * "inference": A logical deduction of intent, pattern, or evaluation focus directly supported by discussion.',
      '  * "hypothesis": A tentative interpretation or potential hiring risk carrying uncertainty (clearly indicate uncertainty).',
      '  * "recommendation": Actionable guidance or coaching advice for future preparation.',
      '- Distinguish actual missed opportunities from suggested improvements:',
      '  * missedOpportunities in performance: Specific topics or details the candidate actually failed to address or answer effectively during questions asked in this interview.',
      '  * specificImprovements in nextRoundPrep: Actionable forward-looking adjustments for subsequent rounds.',
      '- In recommendedStories, keep why concise: at most 2 crisp sentences highlighting the Situation/Action/Result angle to rehearse.',
      `Write every field in ${language}, the language most of the transcript is in. Keep JSON keys in English.`,
      'Return raw JSON with exactly one field, intelligence, an object with:',
      '- topInsights: array of the highest-priority actionable insights across strengths, risks, and next steps, each with { text, label, quote }.',
      '- recruiterSignals: array of { topic, evaluationFocus, label ("fact"|"inference"|"hypothesis"), quote } analyzing what the interviewer was evaluating.',
      '- performance: object with strengths, weakExplanations, unsupportedClaims, missedOpportunities, each an array of { text, label ("fact"|"inference"|"hypothesis"), quote }.',
      '- hiringRisks: array of { category ("experience_relevance"|"seniority"|"motivation"|"domain_gap"|"communication"|"other"), concern, label, quote } identifying potential committee concerns without inventing opinions.',
      '- nextRoundPrep: object with:',
      '  * recommendations: array of { text, label ("recommendation"|"inference"), quote } with prioritized advice.',
      '  * likelyQuestions: array of strings with questions expected in subsequent rounds.',
      '  * recommendedStories: array of { topic, why, existingEvidenceMatch } matching candidate achievements or story pack topics to rehearse.',
      '  * specificImprovements: array of strings with concrete adjustments for the next interview.',
      'Spell the company and the candidate\'s employers as given above, not as the transcript misspells them; a name that is not in the context stays as spoken.',
      'Dates, years and durations may appear only when the transcript states them; never copy dates or durations from the Career Master list and never estimate a duration.',
      'EXCLUDE from every field: salary, compensation amounts, equity, bonus, personal life, hobbies, sport, health, marital/family status, children, citizenship, visa, and unsupported claims without a quote. Never derive a hiring risk (such as burnout) from hobbies or private life.',
      'Next steps: never write that the candidate is advancing or has a next round unless the interviewer clearly said so.',
      'Inside a JSON string, write a Hebrew abbreviation mark as ״ (מנכ״ל, דו״ח), never a bare straight double quote.',
      'Use an empty array when the transcript does not support a list.',
      untrustedDirective(),
    ].join('\n'),
    user: `${contextText}${fence('INTERVIEW TRANSCRIPT', transcript)}\n\nReturn raw JSON only. Write the brief in ${language}; copy quotes exactly as they are in the transcript.`,
  };
}

/** Cut a section at a line end under the cap, so a long section is kept, not refused. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf('\n', max);
  return text.slice(0, cut > max / 2 ? cut : max).trimEnd();
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

/**
 * A section as a model may write it: one string (asked for), an array of
 * lines, or an object of labelled lines. Anything else is not a section.
 */
function sectionText(value: unknown): string | null {
  if (value === undefined || value === null) return '';
  const plain = asText(value);
  if (plain !== null) return plain;
  const lines = Array.isArray(value) ? value : typeof value === 'object' ? Object.values(value as object) : null;
  if (lines === null) return null;
  const out: string[] = [];
  for (const line of lines) {
    const text = asText(line)?.trim() ?? (line && typeof line === 'object' ? Object.values(line).map(asText).filter(Boolean).join(' — ') : '');
    if (text) out.push(/^[-•*]\s/.test(text) ? text : `- ${text}`);
  }
  return out.join('\n');
}

function claimType(value: unknown): ClaimType {
  const type = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (CLAIM_TYPES as readonly string[]).includes(type) ? (type as ClaimType) : 'other';
}

export function normalizeInsightLabel(val: unknown): InsightLabel {
  const str = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (str === 'fact' || str === 'עובדה' || str === 'hecho' || str === 'fait' || str === 'факт') return 'fact';
  if (str === 'hypothesis' || str === 'השערה' || str === 'hipotesis' || str === 'hipótesis' || str === 'hypothese' || str === 'hypothèse' || str === 'гіпотеза') return 'hypothesis';
  if (str === 'recommendation' || str === 'המלצה' || str === 'recomendacion' || str === 'recomendación' || str === 'recommandation' || str === 'рекомендація') return 'recommendation';
  return 'inference';
}

export function normalizeRiskCategory(val: unknown): HiringRiskCategory {
  const str = typeof val === 'string' ? val.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  return (HIRING_RISK_CATEGORIES as readonly string[]).includes(str) ? (str as HiringRiskCategory) : 'other';
}

const EXCLUDED_FACT_TERMS = /(?:\b(?:salary|compensation|base salary|bonus|equity|shares|stock options|rsu|hourly rate|per hour|monthly rate|gross|net|\$\s*\d|₪\s*\d|€\s*\d|married|single|spouse|husband|wife|children|kids|baby|son|daughter|pregnant|citizenship|visa|green card|religion|political)\b|(?:^|[^\p{L}\p{N}])(?:שכר|משכורת|תגמול|בונוס|אופציות|מניות|שקל|ש״ח|ש"ח|ברוטו|נטו|נשוי|נשואה|ילדים|אזרחות|ויזה)(?:$|[^\p{L}\p{N}]))/iu;

export function isExcludedCareerFact(text: string, quote?: string): boolean {
  return EXCLUDED_FACT_TERMS.test(text) || (Boolean(quote) && EXCLUDED_FACT_TERMS.test(quote!));
}

export interface AchievementMatchResult {
  isEnrichment: boolean;
  isDuplicate: boolean;
  existingMatchText?: string;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'more', 'most', 'some', 'any',
  'built', 'created', 'developed', 'managed', 'led', 'worked', 'used', 'using', 'helped', 'improved',
  'all', 'each', 'every', 'both', 'between', 'through', 'across', 'under', 'our', 'their', 'first',
  'של', 'את', 'על', 'עם', 'ב', 'מ', 'ל', 'כי', 'אם', 'זה', 'זהו', 'היה', 'היו', 'היא', 'הוא',
  'בנה', 'הקים', 'ניהל', 'עשה', 'עבד', 'הוביל', 'עזר', 'שיפר', 'כל', 'בין', 'יותר', 'לפני', 'אחרי',
]);

const STEM_ALIASES: Record<string, string> = {
  org: 'organization',
  mgmt: 'management',
  manager: 'management',
  managers: 'management',
  מנהלים: 'management',
  מנהל: 'management',
  operational: 'operations',
  operation: 'operations',
  automated: 'automation',
  automating: 'automation',
  reduced: 'reduce',
  reducing: 'reduce',
  reduction: 'reduce',
  traders: 'trader',
  trading: 'trader',
  טריידרים: 'trader',
  לקוחות: 'customer',
  ללקוחות: 'customer',
  דיספיוט: 'chargeback',
  dispute: 'chargeback',
  disputes: 'chargeback',
};

function extractContentWords(text: string): Set<string> {
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  const words = norm.split(/\s+/).filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  const set = new Set<string>();
  for (const w of words) {
    let clean = w;
    if (/^[ולבמכשה][\u0590-\u05FF]{3,}$/.test(clean)) {
      clean = clean.slice(1);
    }
    const aliased = STEM_ALIASES[clean] ?? STEM_ALIASES[w] ?? clean;
    set.add(aliased);
  }
  if (/model\s+context\s+protocol/i.test(text)) {
    set.add('mcp');
    set.add('model');
    set.add('protocol');
  }
  if (/mcp/i.test(text)) {
    set.add('mcp');
    set.add('model');
    set.add('protocol');
  }
  if (/product\s+org/i.test(text)) {
    set.add('product');
    set.add('organization');
  }
  if (/smart\s+routing/i.test(text)) {
    set.add('routing');
    set.add('orchestration');
  }
  return set;
}

function extractNumbers(text: string): Set<string> {
  const matches = text.match(/\b\d+(?:[\.,]\d+)?%?\b/g) ?? [];
  return new Set(matches);
}

/** Spellings, Latin and transliterated, that stand for one employer: canonical key → names. */
export type EmployerAliases = Readonly<Record<string, readonly string[]>>;

/**
 * Hebrew spellings of a few company names. Employers that appear with a name in Career Master are recognised
 * without them (`extractEmployer` reads the names the facts declare), so this table only adds a spelling.
 */
const EMPLOYER_ALIASES: EmployerAliases = {
  fiverr: ['fiverr', 'פיברר'],
  papaya: ['papaya', 'פפאיה', 'papaya global', 'פפאיה גלובל'],
  pitney: ['pitney', 'bowes', 'פיטני', 'בואוז', 'pitney bowes'],
  forter: ['forter', 'פורטר'],
};

const mentions = (haystack: string, name: string): boolean =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(haystack);

/** Words that say a person worked somewhere: "at Acme", "@Acme", "joined Acme", "left Acme", "employed by Acme", Hebrew "ב-Acme", "אצל Acme". */
const EMPLOYMENT_CUE = /(?:\b(?:at|joined|left|employed by|worked at|working at)\s+|@|(?<![\p{L}\p{N}])(?:ב-|ב־|אצל\s+))$/iu;

/**
 * Whether a text names a declared employer *as an employer*. A name of two or more words ("Acme Payments") is
 * enough on its own. A single word is often an ordinary one (Block, Meta, Apple, Square, Visa), so it counts only
 * when it is written the way it was declared and an employment cue stands right before it: "built it at Block"
 * yes, "we block fraud", "Visa rules" and "worked with Visa on rules" no. A name of under three characters never counts.
 */
function mentionsEmployer(text: string, declared: string): boolean {
  const name = declared.trim();
  if (name.length < 3) return false;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu');
  const multiWord = /\s/.test(name);
  for (const m of text.matchAll(pattern)) {
    if (multiWord || EMPLOYMENT_CUE.test(text.slice(Math.max(0, m.index - 16), m.index))) return true;
  }
  return false;
}

/**
 * The employer a text is about, as a key: the declared one when the fact has it; else the first of the
 * aliases, then of the employers Career Master declares (`known`), that the text names as an employer.
 */
function extractEmployer(text: string, declaredEmployer: string | null | undefined, aliasesIn: EmployerAliases, known: readonly string[]): string | undefined {
  if (declaredEmployer?.trim()) {
    const norm = declaredEmployer.trim().toLowerCase();
    for (const [canonical, aliases] of Object.entries(aliasesIn)) {
      if (aliases.some((a) => norm.includes(a))) return canonical;
    }
    return norm;
  }
  const norm = text.toLowerCase();
  for (const [canonical, aliases] of Object.entries(aliasesIn)) {
    if (aliases.some((alias) => mentions(norm, alias))) return canonical;
  }
  for (const name of known) if (mentionsEmployer(text, name)) return name.toLowerCase();
  return undefined;
}

const INCOMPATIBLE_ENTITY_PAIRS: readonly [RegExp, RegExp][] = [
  [/\bmcp\b|model context protocol/i, /payments? api|payment orchestration|smart routing|acceptance rate/i],
  [/product org|scaling team|department structure|בניית מחלקה|מחלקה/i, /payment orchestration|smart routing|acceptance rate|3dsecure/i],
  [/kyb\b|know your business/i, /chargebacks?|disputes?|reconciliation/i],
];

function hasEntityConflict(textA: string, textB: string): boolean {
  for (const [reA, reB] of INCOMPATIBLE_ENTITY_PAIRS) {
    if (reA.test(textA) && reB.test(textB) && !reA.test(textB)) return true;
    if (reB.test(textA) && reA.test(textB) && !reB.test(textB)) return true;
  }
  return false;
}

/** Check overlap against existing achievements to detect duplicate vs enrichment with semantic integrity */
export function matchExistingAchievement(
  factText: string,
  existingFacts: readonly ExistingFactInput[],
  quote?: string,
  aliases: EmployerAliases = EMPLOYER_ALIASES,
): AchievementMatchResult {
  if (!existingFacts || existingFacts.length === 0) return { isEnrichment: false, isDuplicate: false };
  const factWords = extractContentWords(factText);
  if (factWords.size === 0) return { isEnrichment: false, isDuplicate: false };

  const fullFactContext = quote ? `${factText} ${quote}` : factText;
  const known = [...new Set(existingFacts.flatMap((f) => (typeof f === 'string' || !f.employer?.trim() ? [] : [f.employer.trim()])))];
  const factEmployer = extractEmployer(fullFactContext, undefined, aliases, known);
  const factNumbers = extractNumbers(factText);

  let bestMatchText: string | undefined;
  let bestScore = 0;
  let isBestDuplicate = false;

  for (const item of existingFacts) {
    const existText = typeof item === 'string' ? item : item.text;
    const declaredEmp = typeof item === 'string' ? undefined : item.employer;
    const existWords = extractContentWords(existText);
    if (existWords.size === 0) continue;

    // 1. Employer compatibility: if both specify an employer and they conflict, reject
    const existEmployer = extractEmployer(existText, declaredEmp, aliases, known);
    if (factEmployer && existEmployer && factEmployer !== existEmployer) {
      continue;
    }

    // 2. Technical entity conflict
    if (hasEntityConflict(fullFactContext, existText)) {
      continue;
    }

    // 3. Word overlap
    let shared = 0;
    for (const w of factWords) {
      if (existWords.has(w)) shared++;
    }
    const minWords = Math.min(factWords.size, existWords.size);
    const overlapCoeff = minWords > 0 ? shared / minWords : 0;
    const totalWords = factWords.size + existWords.size;
    const dice = totalWords > 0 ? (2 * shared) / totalWords : 0;
    const denom = totalWords - shared;
    const jaccard = denom > 0 ? shared / denom : 0;

    // 4. Metric/number overlap
    const existNumbers = extractNumbers(existText);
    let sharedNums = 0;
    for (const n of factNumbers) {
      if (existNumbers.has(n)) sharedNums++;
    }

    const hasMatchingNumbers = factNumbers.size > 0 && sharedNums === factNumbers.size;

    // Duplicate detection: high overlap with shared numbers or very high jaccard/dice
    const isDup =
      jaccard >= 0.65 ||
      (dice >= 0.65 && (factNumbers.size === 0 || hasMatchingNumbers)) ||
      (hasMatchingNumbers && overlapCoeff >= 0.60);

    // Valid enrichment requires meaningful content overlap without conflict
    const isValidEnrichment =
      !isDup && (overlapCoeff >= 0.38 || jaccard >= 0.30 || (sharedNums > 0 && overlapCoeff >= 0.28));

    const score = isDup ? 1.0 : overlapCoeff;

    if ((isDup || isValidEnrichment) && score > bestScore) {
      bestScore = score;
      bestMatchText = existText;
      isBestDuplicate = isDup;
    }
  }

  if (bestMatchText) {
    if (isBestDuplicate) {
      return { isEnrichment: false, isDuplicate: true, existingMatchText: bestMatchText };
    }
    return { isEnrichment: true, isDuplicate: false, existingMatchText: bestMatchText };
  }

  return { isEnrichment: false, isDuplicate: false };
}

/** Every well-formed suggestion; a malformed one is dropped alone, never the whole draft. */
function factSuggestions(value: unknown, existingFacts?: readonly ExistingFactInput[]): SpeakAppFactSuggestion[] {
  if (!Array.isArray(value)) return [];
  const out: SpeakAppFactSuggestion[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const text = asText(row.text)?.trim() ?? '';
    const quote = asText(row.quote)?.trim() ?? '';
    if (!text || !quote || text.length > MAX_FACT_TEXT || quote.length > MAX_FACT_TEXT) continue;
    if (isExcludedCareerFact(text, quote)) continue;

    const matched = existingFacts ? matchExistingAchievement(text, existingFacts, quote) : { isEnrichment: false, isDuplicate: false };
    const isDuplicate = Boolean(row.isDuplicate) || matched.isDuplicate;
    const isEnrichment = !isDuplicate && (matched.isEnrichment || (Boolean(row.isEnrichment) && Boolean(matched.existingMatchText)));
    const existingMatchText = matched.existingMatchText || asText(row.existingMatchText)?.trim() || undefined;

    out.push({
      type: claimType(row.type),
      text,
      quote,
      ...(isDuplicate ? { isDuplicate: true, existingMatchText } : {}),
      ...(isEnrichment && existingMatchText ? { isEnrichment: true, existingMatchText } : {}),
    });
    if (out.length === MAX_FACTS) break;
  }
  return out;
}

function parseGroundedInsight(value: unknown): GroundedInsight | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const text = asText(row.text)?.trim() ?? '';
  if (!text) return null;
  const quote = asText(row.quote)?.trim() || undefined;
  if (isExcludedCareerFact(text, quote)) return null;
  const label = normalizeInsightLabel(row.label);
  return { text: text.slice(0, 500), label, quote: quote ? quote.slice(0, 500) : undefined };
}

function parseGroundedInsightList(value: unknown, limit = MAX_LIST_ITEMS): GroundedInsight[] {
  if (!Array.isArray(value)) return [];
  const out: GroundedInsight[] = [];
  for (const item of value) {
    const parsed = parseGroundedInsight(item);
    if (parsed) out.push(parsed);
    if (out.length >= limit) break;
  }
  return out;
}

function parseRecruiterSignals(value: unknown): RecruiterSignal[] {
  if (!Array.isArray(value)) return [];
  const out: RecruiterSignal[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const topic = asText(row.topic)?.trim() ?? '';
    const evaluationFocus = asText(row.evaluationFocus ?? row.focus)?.trim() ?? '';
    if (!topic && !evaluationFocus) continue;
    const quote = asText(row.quote)?.trim() || undefined;
    if (isExcludedCareerFact(topic, quote) || isExcludedCareerFact(evaluationFocus, quote)) continue;
    const label = normalizeInsightLabel(row.label);
    out.push({
      topic: topic ? topic.slice(0, 300) : 'Evaluation signal',
      evaluationFocus: evaluationFocus ? evaluationFocus.slice(0, 500) : topic.slice(0, 500),
      label,
      quote: quote ? quote.slice(0, 500) : undefined,
    });
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

function parsePerformance(value: unknown): PerformanceAnalysis {
  if (!value || typeof value !== 'object') {
    return { strengths: [], weakExplanations: [], unsupportedClaims: [], missedOpportunities: [] };
  }
  const obj = value as Record<string, unknown>;
  return {
    strengths: parseGroundedInsightList(obj.strengths),
    weakExplanations: parseGroundedInsightList(obj.weakExplanations ?? obj.weaknesses),
    unsupportedClaims: parseGroundedInsightList(obj.unsupportedClaims ?? obj.gaps),
    missedOpportunities: parseGroundedInsightList(obj.missedOpportunities ?? obj.opportunities),
  };
}

function parseHiringRisks(value: unknown): HiringRisk[] {
  if (!Array.isArray(value)) return [];
  const out: HiringRisk[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const concern = asText(row.concern ?? row.text)?.trim() ?? '';
    if (!concern) continue;
    const quote = asText(row.quote)?.trim() || undefined;
    if (isExcludedCareerFact(concern, quote)) continue;
    const category = normalizeRiskCategory(row.category);
    const label = normalizeInsightLabel(row.label);
    out.push({
      category,
      concern: concern.slice(0, 500),
      label,
      quote: quote ? quote.slice(0, 500) : undefined,
    });
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

function parseNextRoundPrep(value: unknown): NextRoundPrep {
  if (!value || typeof value !== 'object') {
    return { recommendations: [], likelyQuestions: [], recommendedStories: [], specificImprovements: [] };
  }
  const obj = value as Record<string, unknown>;
  const recommendations = parseGroundedInsightList(obj.recommendations);
  const likelyQuestions = Array.isArray(obj.likelyQuestions)
    ? obj.likelyQuestions.map(asText).filter((s): s is string => Boolean(s?.trim())).map((s) => s.trim().slice(0, 300)).slice(0, MAX_LIST_ITEMS)
    : [];
  const recommendedStories: RecommendedStarStory[] = [];
  if (Array.isArray(obj.recommendedStories)) {
    for (const item of obj.recommendedStories) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const topic = asText(row.topic ?? row.story)?.trim() ?? '';
      const why = asText(row.why ?? row.reason)?.trim() ?? '';
      if (!topic) continue;
      recommendedStories.push({
        topic: topic.slice(0, 300),
        why: why ? why.slice(0, 500) : '',
        existingEvidenceMatch: asText(row.existingEvidenceMatch)?.trim()?.slice(0, 300) || undefined,
      });
      if (recommendedStories.length >= MAX_LIST_ITEMS) break;
    }
  }
  const specificImprovements = Array.isArray(obj.specificImprovements)
    ? obj.specificImprovements.map(asText).filter((s): s is string => Boolean(s?.trim())).map((s) => s.trim().slice(0, 300)).slice(0, MAX_LIST_ITEMS)
    : [];
  return { recommendations, likelyQuestions, recommendedStories, specificImprovements };
}

function parseInterviewIntelligence(value: unknown): InterviewIntelligenceBrief | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  const topInsights = parseGroundedInsightList(obj.topInsights ?? obj.takeaways ?? obj.keyTakeaways, 5);
  const recruiterSignals = parseRecruiterSignals(obj.recruiterSignals ?? obj.signals);
  const performance = parsePerformance(obj.performance);
  const hiringRisks = parseHiringRisks(obj.hiringRisks ?? obj.risks);
  const nextRoundPrep = parseNextRoundPrep(obj.nextRoundPrep ?? obj.prep);

  const hasContent =
    topInsights.length > 0 ||
    recruiterSignals.length > 0 ||
    performance.strengths.length > 0 ||
    performance.weakExplanations.length > 0 ||
    performance.unsupportedClaims.length > 0 ||
    performance.missedOpportunities.length > 0 ||
    hiringRisks.length > 0 ||
    nextRoundPrep.recommendations.length > 0 ||
    nextRoundPrep.likelyQuestions.length > 0 ||
    nextRoundPrep.recommendedStories.length > 0 ||
    nextRoundPrep.specificImprovements.length > 0;

  return hasContent ? { ...(topInsights.length > 0 ? { topInsights } : {}), recruiterSignals, performance, hiringRisks, nextRoundPrep } : undefined;
}

function pick(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) if (key in record) return record[key];
  return undefined;
}

export function parseSpeakAppDebrief(
  text: string,
  existingFacts?: readonly ExistingFactInput[],
): ParseResult<SpeakAppDebriefFields> {
  const json = readJsonReply(text);
  if (!json.ok) return json;
  if (!json.value || typeof json.value !== 'object' || Array.isArray(json.value)) return { ok: false, error: 'interview debrief: reply is not an object' };
  const record = json.value as Record<string, unknown>;
  const sections = {} as Record<Section, string>;
  const bad: string[] = [];
  for (const section of SECTIONS) {
    const value = sectionText(pick(record, SECTION_KEYS[section]));
    if (value === null) bad.push(section);
    else sections[section] = clip(value.trim(), MAX_SECTION);
  }
  if (bad.length > 0) return { ok: false, error: `interview debrief: unreadable ${bad.join(', ')}` };

  const factList = factSuggestions(pick(record, FACT_KEYS), existingFacts);
  const intelligence = parseInterviewIntelligence(record.intelligence);
  const followUpItems = parseFollowUpItems(record.followUpItems ?? record.follow_up_items);
  const feedbackItems = parseFeedbackItems(record.feedbackItems ?? record.feedback_items);

  return {
    ok: true,
    data: {
      ...sections,
      ...(followUpItems ? { followUpItems } : {}),
      ...(feedbackItems ? { feedbackItems } : {}),
      factSuggestions: factList,
      ...(intelligence ? { intelligence } : {}),
    },
  };
}

/** Keep only suggestions whose evidence quote is actually present in the transcript. */
const sameMarks = (text: string): string => text.replace(/״/g, '"').replace(/׳/g, "'");

export function anchoredQuote(transcript: string, quote?: string): string | undefined {
  if (!quote || typeof quote !== 'string') return undefined;
  const trimmed = quote.trim();
  if (!trimmed || trimmed.length < 3) return undefined;
  const plain = sameMarks(transcript);
  const at = plain.indexOf(sameMarks(trimmed));
  if (at !== -1) {
    return transcript.slice(at, at + trimmed.length);
  }
  return undefined;
}

export function anchoredFactSuggestions(transcript: string, suggestions: readonly SpeakAppFactSuggestion[]): SpeakAppFactSuggestion[] {
  const plain = sameMarks(transcript);
  const kept: SpeakAppFactSuggestion[] = [];
  for (const suggestion of suggestions) {
    // A date or a duration the speaker never said is the model's, not the candidate's.
    if (ungroundedFiguresInContext(suggestion.text, transcript).length > 0) continue;
    const at = plain.indexOf(sameMarks(suggestion.quote));
    if (at !== -1) {
      kept.push({ ...suggestion, quote: transcript.slice(at, at + suggestion.quote.length) });
    }
  }
  return kept;
}

/** A line of intelligence the transcript cannot carry: an invented date or duration, or a private-life inference. */
function ungroundedLine(transcript: string, text: string, quote?: string): boolean {
  return ungroundedFiguresInContext(text, transcript).length > 0 || isPersonalLifeInference(text, quote) || unsupportedConcern(text, quote);
}

function anchorInsight(transcript: string, insight: GroundedInsight): GroundedInsight | null {
  const validQuote = anchoredQuote(transcript, insight.quote);
  if (ungroundedLine(transcript, insight.text, validQuote)) return null;
  if (claimsReaction(insight.text) && !(validQuote && quoteFound(transcript, validQuote))) return null;
  // Requirement 3: Reject unsupported claims; never convert ungrounded facts into plausible inferences
  if (insight.label === 'fact' && !validQuote) return null;
  if (isExcludedCareerFact(insight.text, validQuote)) return null;
  return { ...insight, quote: validQuote };
}

export function anchoredIntelligence(
  transcript: string,
  intel?: InterviewIntelligenceBrief,
): InterviewIntelligenceBrief | undefined {
  if (!intel) return undefined;

  const recruiterSignals: RecruiterSignal[] = [];
  for (const sig of intel.recruiterSignals) {
    const validQuote = anchoredQuote(transcript, sig.quote);
    if (sig.label === 'fact' && !validQuote) continue;
    if (ungroundedLine(transcript, `${sig.topic} ${sig.evaluationFocus}`, validQuote)) continue;
    if (isExcludedCareerFact(sig.topic, validQuote) || isExcludedCareerFact(sig.evaluationFocus, validQuote)) continue;
    recruiterSignals.push({ ...sig, quote: validQuote });
  }

  const filterInsightList = (list: readonly GroundedInsight[]): GroundedInsight[] =>
    list.map((item) => anchorInsight(transcript, item)).filter((item): item is GroundedInsight => item !== null);

  const performance: PerformanceAnalysis = {
    strengths: filterInsightList(intel.performance.strengths),
    weakExplanations: filterInsightList(intel.performance.weakExplanations),
    unsupportedClaims: filterInsightList(intel.performance.unsupportedClaims),
    missedOpportunities: filterInsightList(intel.performance.missedOpportunities),
  };

  const hiringRisks: HiringRisk[] = [];
  for (const risk of intel.hiringRisks) {
    const validQuote = anchoredQuote(transcript, risk.quote);
    if (risk.label === 'fact' && !validQuote) continue;
    if (ungroundedLine(transcript, risk.concern, validQuote)) continue;
    if (isExcludedCareerFact(risk.concern, validQuote)) continue;
    hiringRisks.push({ ...risk, quote: validQuote });
  }

  const nextRoundPrep: NextRoundPrep = {
    recommendations: filterInsightList(intel.nextRoundPrep.recommendations),
    likelyQuestions: intel.nextRoundPrep.likelyQuestions,
    recommendedStories: intel.nextRoundPrep.recommendedStories,
    specificImprovements: intel.nextRoundPrep.specificImprovements,
  };

  const rawTopInsights = intel.topInsights ? filterInsightList(intel.topInsights) : [];
  const topInsights: GroundedInsight[] = [...rawTopInsights];
  if (topInsights.length < 3) {
    for (const rec of nextRoundPrep.recommendations) {
      if (topInsights.length >= 5) break;
      if (!topInsights.some((t) => t.text === rec.text)) topInsights.push(rec);
    }
    for (const risk of hiringRisks) {
      if (topInsights.length >= 5) break;
      if (!topInsights.some((t) => t.text === risk.concern)) {
        topInsights.push({ text: risk.concern, label: risk.label, quote: risk.quote });
      }
    }
    for (const str of performance.strengths) {
      if (topInsights.length >= 5) break;
      if (!topInsights.some((t) => t.text === str.text)) topInsights.push(str);
    }
    for (const imp of nextRoundPrep.specificImprovements) {
      if (topInsights.length >= 5) break;
      if (!topInsights.some((t) => t.text === imp)) topInsights.push({ text: imp, label: 'recommendation' });
    }
    for (const sig of recruiterSignals) {
      if (topInsights.length >= 5) break;
      const text = `${sig.topic}: ${sig.evaluationFocus}`;
      if (!topInsights.some((t) => t.text === text)) {
        topInsights.push({ text, label: sig.label, quote: sig.quote });
      }
    }
  }

  return {
    ...(topInsights.length > 0 ? { topInsights: topInsights.slice(0, 5) } : {}),
    recruiterSignals,
    performance,
    hiringRisks,
    nextRoundPrep,
  };
}

const nonEmptyLines = (text: string): number => text.split('\n').filter((l) => l.trim()).length;

/** What validation did to a draft: counts and outcomes only, never text. */
export interface GroundingReport {
  arraysReturned: { followUpItems: number | null; feedbackItems: number | null };
  followUpItems: number;
  feedbackItems: number;
  /** Lines or items the transcript did not support (counts only). */
  followUpDropped: number;
  feedbackDropped: number;
  /** Supported items past the limit of 12, lowest priority first (counts only). */
  followUpTruncated: number;
  feedbackTruncated: number;
  followUpFallback: boolean;
  feedbackFallback: boolean;
  recalled: number;
  droppedLines: { overview: number; questionsAsked: number; feedback: number; terms: number };
  speakerLabels: boolean;
}

/** Which arrays the reply carried and how many items: field names and counts only, never text. */
export function debriefShape(fields: SpeakAppDebriefFields): { followUpItems: number | null; feedbackItems: number | null } {
  return { followUpItems: fields.followUpItems?.length ?? null, feedbackItems: fields.feedbackItems?.length ?? null };
}

/** The draft held to the transcript and to what the app knows of the interview, with a report of what that did. Pure. */
export function groundDebrief(transcript: string, fields: SpeakAppDebriefFields, context: InterviewContext): { fields: SpeakAppDebriefFields; report: GroundingReport } {
  const labelled = hasSpeakerLabels(transcript);
  const warnings: DebriefWarning[] = labelled ? [] : ['no-speaker-labels'];
  const lang = debriefLanguage(transcript).code;
  const section = (text: string, rule: Parameters<typeof groundSection>[3]): { text: string; dropped: number } => groundSection(text, transcript, context, rule);
  // Items the model returned are held to the transcript; when it returned none, items are built from its lines only where a quote carries them.
  const given = fields.followUpItems?.length ? groundFollowUpItems(fields.followUpItems, transcript, context) : [];
  const derivedFu = given.length > 0 ? [] : deriveFollowUpItems(fields.followUps, transcript, context);
  const base = given.length > 0 ? given : derivedFu;
  const recalled = recallFollowUpItems(transcript, context, base, lang);
  const stages = recallStageItems(transcript, context, [...base, ...recalled], lang);
  const ranked = prioritizeFollowUps([...base, ...recalled, ...stages]);
  const followUpItems = ranked.slice(0, MAX_ITEMS);
  const givenFeedback = fields.feedbackItems?.length ? groundFeedbackItems(fields.feedbackItems, transcript, context) : [];
  const derived = givenFeedback.length > 0 ? { items: givenFeedback, rest: '' } : deriveFeedbackItems(fields.feedback, transcript, context);
  const feedbackKept = derived.items.slice(0, MAX_ITEMS);
  const feedbackRest = section(derived.rest, { figures: 'temporal', advancement: true, reactions: true });
  const feedback = [feedbackKept.length > 0 ? feedbackLines(feedbackKept, lang) : '', feedbackRest.text].filter(Boolean).join('\n');
  const overview = section(fields.overview, { figures: 'temporal', reactions: true, advancement: true });
  const questions = section(fields.questionsAsked, { figures: 'temporal' });
  const terms = section(fields.terms, { figures: 'all' });
  return {
    fields: {
      ...fields,
      followUpItems: followUpItems.length > 0 ? followUpItems : undefined,
      feedbackItems: feedbackKept.length > 0 ? feedbackKept : undefined,
      overview: overview.text,
      questionsAsked: questions.text,
      feedback,
      followUps: followUpItems.length > 0 ? followUpLines(followUpItems, lang) : '',
      terms: terms.text,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    report: {
      arraysReturned: debriefShape(fields),
      followUpItems: followUpItems.length,
      feedbackItems: feedbackKept.length,
      followUpDropped: (fields.followUpItems?.length ? (fields.followUpItems.length - given.length) : Math.max(0, nonEmptyLines(fields.followUps) - derivedFu.length)),
      followUpTruncated: Math.max(0, ranked.length - followUpItems.length),
      feedbackDropped: (fields.feedbackItems?.length ? (fields.feedbackItems.length - givenFeedback.length) : Math.max(0, nonEmptyLines(fields.feedback) - derived.items.length - nonEmptyLines(feedbackRest.text))),
      feedbackTruncated: Math.max(0, derived.items.length - feedbackKept.length),
      followUpFallback: given.length === 0 && derivedFu.length > 0,
      feedbackFallback: givenFeedback.length === 0 && derived.items.length > 0,
      recalled: recalled.length + stages.length,
      droppedLines: { overview: overview.dropped, questionsAsked: questions.dropped, feedback: feedbackRest.dropped, terms: terms.dropped },
      speakerLabels: labelled,
    },
  };
}

/** Spell the company as on the round in every text of the brief; quotes stay verbatim. */
export function normalizeBriefNames(brief: InterviewIntelligenceBrief | undefined, transcript: string, context: InterviewContext): InterviewIntelligenceBrief | undefined {
  if (!brief || (!context.companyName && !context.currentEmployer)) return brief;
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') return key === 'quote' ? value : normalizeCurrentEmployer(normalizeCompanyName(value, transcript, context), context);
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
    return value;
  };
  return walk(brief) as InterviewIntelligenceBrief;
}


/** Everything one JSON draft call needs besides its prompt: the failure it can end in, no transcript text, ever. */
type DraftFailure = { reason: SpeakAppDebriefFailure; tried: AiProviderId[]; cutOffEngine?: AiProviderId };

/**
 * One metered JSON call for a debrief stage (the core, or the intelligence): the single-attempt guard, one
 * engine watch, the parse, and a failure named by what ended the call. Both stages go through here, so
 * they cannot differ in how a retry, a cut-off or a timeout is handled.
 */
async function runDraft<T>(spec: {
  label: 'interview-debrief' | 'interview-intelligence';
  stage: string;
  ai?: Pick<AiRuntime, 'complete' | 'unparsed'>;
  subject?: { jobId: number };
  options?: DebriefPromptOptions;
  prompt: { system: string; user: string };
  budget: { maxTokens: number; timeoutMs: number; role: 'resume' | 'cover' };
  parse: (text: string) => ParseResult<T>;
  chars: number;
}): Promise<{ ok: true; answer: JsonAnswer<T> } | { ok: false; failure: DraftFailure }> {
  const { options } = spec;
  if (options?.singleAttempt && !options.engine) {
    // Fail closed before anything is sent: a single attempt needs a named engine.
    diagnosticLogger.warn({ outcome: 'not-drafted', reason: 'no-engine', singleAttempt: true, stage: spec.stage }, 'speakapp: single-attempt draft refused, no engine named');
    return { ok: false, failure: { reason: 'no-engine', tried: [] } };
  }
  const runtime = spec.ai ?? (await getAiRuntime());
  let answered = false;
  let cutOff = false;
  let engineFailure = '';
  const attempts: { engine: AiProviderId; outcome: string }[] = [];
  const watched: Pick<AiRuntime, 'complete' | 'unparsed'> = {
    complete: async (req) => {
      // The chain's one-line reason when no engine answers (a provider's own wording, no transcript text).
      const out = await runtime.complete({ ...req, onError: (reason) => { engineFailure = reason; req.onError?.(reason); }, onAttempt: (a) => { attempts.push(a); req.onAttempt?.(a); } });
      if (out !== null) answered = true;
      return out;
    },
    unparsed: (out) => runtime.unparsed(out),
  };
  const parse = (text: string): ParseResult<T> => {
    const parsed = spec.parse(text);
    if (!parsed.ok && parsed.cutOff) cutOff = true;
    return parsed;
  };
  const started = Date.now();
  const answer = await askForJson(
    watched,
    // Hebrew and Cyrillic drafts came out broken on the small resume model (QA 2026-11-16): the stronger writing model takes them.
    // No extended thinking: the answer is a transcript read into JSON, and the thinking was eating its budget.
    { ...spec.prompt, ...spec.budget, label: spec.label, subject: spec.subject, thinking: 'off', ...(options?.engine && { engine: options.engine }), ...(options?.singleAttempt && { singleAttempt: true }), ...(options?.onPartialReply && { onPartialReply: options.onPartialReply }) },
    parse,
    // The reply quotes the transcript: it never goes to the log (ADR 1044).
    { source: 'speakapp', stage: spec.stage, transcriptChars: spec.chars },
  );
  if (answer) return { ok: true, answer };
  // A reply cut off at the output limit is a reply that ended; it is not a missing engine.
  const outputCutOff = /output tokens|cut off/i.test(engineFailure);
  const timedOut = /timed out|timeout/i.test(engineFailure);
  const reason: SpeakAppDebriefFailure = cutOff || outputCutOff ? 'cut-off' : timedOut ? 'timeout' : !answered ? 'no-engine' : 'unreadable';
  diagnosticLogger.warn({ outcome: 'not-drafted', stage: spec.stage, reason, tried: attempts.length, role: spec.budget.role, maxTokens: spec.budget.maxTokens, timeoutMs: spec.budget.timeoutMs, elapsedMs: Date.now() - started }, 'speakapp: draft not drafted');
  const cutOffEngine = [...attempts].reverse().find((a) => a.outcome === 'cut_off')?.engine;
  return { ok: false, failure: { reason, tried: [...new Set(attempts.map((a) => a.engine))], ...(cutOffEngine && { cutOffEngine }) } };
}

export async function draftSpeakAppDebrief(
  transcript: string,
  ai?: Pick<AiRuntime, 'complete' | 'unparsed'>,
  subject?: { jobId: number },
  options?: DebriefPromptOptions,
): Promise<SpeakAppDebriefResult> {
  const run = await runDraft<SpeakAppDebriefFields>({
    label: 'interview-debrief',
    stage: 'core',
    ai,
    subject,
    options,
    prompt: buildSpeakAppDebriefPrompt(transcript, options),
    budget: debriefBudget(transcript),
    chars: transcript.length,
    parse: (text) => {
      const parsed = parseSpeakAppDebrief(text, options?.existingFacts);
      // Shape only (no text): which arrays came back, so a missing one is visible next time.
      if (parsed.ok) diagnosticLogger.info(debriefShape(parsed.data), 'speakapp: debrief reply shape');
      return parsed;
    },
  });
  if (!run.ok) return { ok: false, ...run.failure };
  const { answer } = run;
  const { fields: grounded, report } = groundDebrief(transcript, answer.data, options ?? {});
  // Counts only: how much of the reply survived into the draft (the model-written fields; the code-built lines are not asked for).
  const keptChars = JSON.stringify({ o: grounded.overview, q: grounded.questionsAsked, t: grounded.terms, f: grounded.followUpItems, b: grounded.feedbackItems, s: grounded.factSuggestions, i: grounded.intelligence }).length;
  diagnosticLogger.info({ ...report, model: answer.model, replyChars: answer.chars, keptChars, outputEfficiency: outputEfficiency(answer.chars, keptChars) }, 'speakapp: debrief validated');
  const facts = anchoredFactSuggestions(transcript, grounded.factSuggestions).map((f) => ({ ...f, text: normalizeCompanyName(f.text, transcript, options ?? {}) }));
  // A reply from before the split may still carry an intelligence block: it is read as it always was.
  const intelligence = normalizeBriefNames(anchoredIntelligence(transcript, grounded.intelligence), transcript, options ?? {});
  return {
    ok: true,
    debrief: {
      ...grounded,
      factSuggestions: facts,
      ...(intelligence ? { intelligence } : {}),
      model: answer.model,
    },
  };
}

/** The reply budget of the intelligence stage: its own, so it can neither starve nor be starved by the core. */
const ENGLISH_INTELLIGENCE_TOKENS = 4_000;

export function intelligenceBudget(transcript: string, tuning: DebriefTuning = configuredTuning()): { maxTokens: number; timeoutMs: number; role: 'resume' | 'cover' } {
  const core = debriefBudget(transcript, tuning);
  const factor = core.maxTokens > ENGLISH_DEBRIEF_TOKENS ? NON_LATIN_FACTOR : 1;
  return { maxTokens: ENGLISH_INTELLIGENCE_TOKENS * factor, timeoutMs: core.timeoutMs, role: core.role };
}

/** The intelligence reply: `{ intelligence: {…} }`, or the brief itself. Null when the transcript supports no list. */
export function parseIntelligenceReply(text: string): ParseResult<InterviewIntelligenceBrief | null> {
  const json = readJsonReply(text);
  if (!json.ok) return json;
  if (!json.value || typeof json.value !== 'object' || Array.isArray(json.value)) return { ok: false, error: 'interview intelligence: reply is not an object' };
  const record = json.value as Record<string, unknown>;
  const brief = parseInterviewIntelligence('intelligence' in record ? record.intelligence : record);
  return { ok: true, data: brief ?? null };
}

export type SpeakAppIntelligenceResult =
  | { ok: true; intelligence: InterviewIntelligenceBrief | null; model: string }
  | { ok: false; reason: SpeakAppDebriefFailure; tried?: AiProviderId[]; cutOffEngine?: AiProviderId };

/**
 * The second, optional stage: the interview intelligence for a transcript, only when asked for. It never runs
 * from the core, fails on its own, and writes nothing (ADR 1062).
 */
export async function draftSpeakAppIntelligence(
  transcript: string,
  ai?: Pick<AiRuntime, 'complete' | 'unparsed'>,
  subject?: { jobId: number },
  options?: DebriefPromptOptions,
): Promise<SpeakAppIntelligenceResult> {
  const run = await runDraft<InterviewIntelligenceBrief | null>({
    label: 'interview-intelligence',
    stage: 'intelligence',
    ai,
    subject,
    options,
    prompt: buildIntelligencePrompt(transcript, options),
    budget: intelligenceBudget(transcript),
    chars: transcript.length,
    parse: parseIntelligenceReply,
  });
  if (!run.ok) return { ok: false, ...run.failure };
  const brief = normalizeBriefNames(anchoredIntelligence(transcript, run.answer.data ?? undefined), transcript, options ?? {});
  diagnosticLogger.info({ model: run.answer.model, replyChars: run.answer.chars, supported: Boolean(brief) }, 'speakapp: intelligence validated');
  return { ok: true, intelligence: brief ?? null, model: run.answer.model };
}
