import type { MatchKeyword, PostingBrief } from './prompts';

/*
 * Persist-time guard over the one model-written flag that caps the score:
 * `primary` (gotcha 11, score.ts:primaryCap). The cap was built for
 * engineering, where a Laravel resume must not score 82 against a Node.js
 * posting. It asks whether the candidate writes the code the role is written
 * in, so it is right only where the posting is hands-on technical work.
 *
 * Measured on a product-lead posting (2026-12-24): the model marked
 * "AI agents" primary. It was the posting's title term (priority 2) and a
 * requirement about EXPERIENCE, not a language or framework, and it held the
 * ceiling at 70, under the pack's floor of 75, for a product role the
 * classifier scored 97.
 *
 * Two rules, both read off stored fields, never asked of a model:
 *  1. A primary mark stands only on a priority-1 term, the prompt's own class
 *     for required technical skills. Priority 2 is the posted title, 3 a
 *     methodology, 4 a domain: none of them is a stack.
 *  2. A posting whose discipline is not hands-on technical work (product,
 *     program, design, sales…), as the brief names it, has no primary stack
 *     at all. Its must-haves still weigh in the score; only the cap goes.
 * A discipline the words below do not place keeps today's behaviour: the cap
 * is a safeguard, and an unknown role is no reason to drop it.
 */

export type Discipline = 'technical' | 'non-technical' | 'unknown';

/** Hands-on technical work. Read first, so "product engineering" and "solutions engineer" stay technical. */
const TECHNICAL =
  /\b(?:engineer(?:ing|s)?|developers?|software|programming|devops|site reliability|sre|firmware|embedded|front[- ]?end|back[- ]?end|full[- ]?stack|data scien\w*|machine learning|qa|quality assurance|test automation|architects?|architecture|infrastructure|(?:web|mobile|app|game) development)\b/i;
/** Disciplines whose day-to-day work is not written in a stack. */
const NON_TECHNICAL =
  /\b(?:product|program|project|marketing|sales|business|design|designer|ux|ui|customer|success|support|operations|finance|accounting|legal|hr|people|recruit\w*|talent|executive|strategy|consult\w*|partnerships?|content|communications|leadership)\b/i;

function placeOne(text: string): Discipline {
  if (!text.trim()) return 'unknown';
  if (TECHNICAL.test(text)) return 'technical';
  if (NON_TECHNICAL.test(text)) return 'non-technical';
  return 'unknown';
}

/** The posting's discipline, from the brief's family first and the posted title when the family does not say. */
export function postingDiscipline(brief: PostingBrief | null | undefined): Discipline {
  if (!brief) return 'unknown';
  const family = placeOne(brief.role.family);
  return family !== 'unknown' ? family : placeOne(brief.role.posted_title);
}

/** The prompt's class for required technical skills (prompts.ts:RULE_KEYWORDS). */
const TECHNICAL_PRIORITY = 1;

export interface CoreStackReport {
  keywords: MatchKeyword[];
  /** Terms whose primary mark was dropped — the regression metric. */
  dropped: string[];
  discipline: Discipline;
}

export function reconcilePrimary(keywords: MatchKeyword[], brief: PostingBrief | null | undefined): CoreStackReport {
  const discipline = postingDiscipline(brief);
  const dropped: string[] = [];
  const next = keywords.map((k) => {
    if (!k.primary) return k;
    if (discipline !== 'non-technical' && k.priority === TECHNICAL_PRIORITY) return k;
    dropped.push(k.term);
    return { ...k, primary: false };
  });
  return { keywords: next, dropped, discipline };
}

/** "Primary stack 2/9 (…) — rest": the opening the summary rule asks for (prompts.ts:RULE_SUMMARY). */
const STACK_VERDICT = /^\s*primary stack\s+\d+\s*\/\s*\d+\s*(?:\([^)]*\))?\s*[—–:-]*\s*/i;

/**
 * The model's summary with its stack count replaced by the one the code
 * computed (score.ts), so the sentence above the score cannot say 2/9 beside
 * a breakdown that says 1/2. The model's parenthesis lists ITS items, so it
 * goes with the count. With no primary stack the opening is dropped. A
 * summary that does not open with a count, or a row with no breakdown, is
 * returned as written.
 */
export function summaryWithCodeStack(summary: string, breakdown: { primaryPresent: number; primaryTotal: number } | null): string {
  if (!breakdown || !STACK_VERDICT.test(summary)) return summary;
  const rest = summary.replace(STACK_VERDICT, '');
  if (breakdown.primaryTotal === 0) return rest.charAt(0).toUpperCase() + rest.slice(1);
  return `Primary stack ${breakdown.primaryPresent}/${breakdown.primaryTotal} — ${rest}`;
}
