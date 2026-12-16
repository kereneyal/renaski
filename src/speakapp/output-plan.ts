/*
 * The interview debrief's output contract, as numbers. The prompt asks for these ceilings, and a test holds
 * their worst case under the provider's output-token budget, so the two cannot drift apart again (the
 * contract before this asked for up to 24 quoted items, 12 facts and five sections of 3,000 characters,
 * which no budget could hold: both live runs were cut off at the limit).
 *
 * Everything here is an ESTIMATE, not a token count: the characters-per-token ratios are measured
 * rules of thumb and the provider's tokenizer decides the real number. The ceilings are conservative
 * on purpose, and the live ledger (`outputTokens`) is the only authority.
 *
 * Pure: no I/O. Counts are what the PROMPT asks for; the parser still accepts a little more and never
 * discards a supported item for being over it (the reply is not asked to be longer, it is not cut shorter).
 */

/** An evidence quote: the shortest span that shows the point. */
export const QUOTE_WORDS = 15;

export interface PlanEntry {
  /** The field, as the prompt names it. */
  field: string;
  /** How many the prompt allows (1 for a string section). */
  count: number;
  /** Characters of JSON one of them takes, keys and quotes included, at the ceiling. */
  chars: number;
}

/** The core debrief: what the person needs to save, one reply of its own. */
export const CORE_PLAN: readonly PlanEntry[] = [
  { field: 'overview', count: 1, chars: 1_000 },
  { field: 'questionsAsked', count: 1, chars: 800 },
  { field: 'terms', count: 1, chars: 800 },
  { field: 'followUpItems', count: 8, chars: 300 },
  { field: 'feedbackItems', count: 5, chars: 280 },
  { field: 'factSuggestions', count: 5, chars: 380 },
];

/** The interview intelligence: an enrichment, asked for on its own and never with the core. */
export const INTELLIGENCE_PLAN: readonly PlanEntry[] = [
  { field: 'topInsights', count: 4, chars: 300 },
  { field: 'recruiterSignals', count: 3, chars: 300 },
  // strengths, weakExplanations, unsupportedClaims, missedOpportunities: two each.
  { field: 'performance', count: 8, chars: 280 },
  { field: 'hiringRisks', count: 3, chars: 300 },
  { field: 'recommendations', count: 3, chars: 300 },
  { field: 'likelyQuestions', count: 4, chars: 100 },
  { field: 'recommendedStories', count: 2, chars: 280 },
  { field: 'specificImprovements', count: 3, chars: 110 },
];

const ALL: readonly PlanEntry[] = [...CORE_PLAN, ...INTELLIGENCE_PLAN];

/**
 * How far past its ceilings a model ran in the one captured live reply (core 8,684 characters against 8,300
 * planned; the unfinished intelligence 12,196 against 7,430, about 1.6, with a tail still to come). The plans
 * are held under their budgets with this much room, so a model that ignores the ceilings by that much still
 * fits, instead of the budget resting on its compliance.
 */
export const OBSERVED_OVERSHOOT = 1.8;

/** How many a field may hold in the prompt. */
export function planCount(field: string): number {
  const entry = ALL.find((e) => e.field === field);
  if (!entry) throw new Error(`no output plan for ${field}`);
  return field === 'performance' ? entry.count / 4 : entry.count;
}

/** The ceiling of a string section, in characters. */
function planChars(field: string): number {
  const entry = ALL.find((e) => e.field === field);
  if (!entry) throw new Error(`no output plan for ${field}`);
  return entry.chars;
}

/** Everything the reply could hold if every field were filled to its ceiling, in characters. */
export function worstCaseChars(plan: readonly PlanEntry[] = CORE_PLAN): number {
  return plan.reduce((sum, e) => sum + e.count * e.chars, 0);
}

/**
 * Characters per output token, measured on JSON: English about four, kept at 3.5 for the braces and quotes
 * (the one captured live reply read 4.18); Hebrew and Cyrillic about 1.8 (three tokens a word). Conservative on purpose.
 */
export const CHARS_PER_TOKEN = { latin: 3.5, nonLatin: 1.8 } as const;

/** An ESTIMATE of the most tokens a reply at the ceilings takes (not a guaranteed count). */
export function worstCaseTokens(nonLatin: boolean, plan: readonly PlanEntry[] = CORE_PLAN, overshoot = 1): number {
  return Math.ceil((worstCaseChars(plan) * overshoot) / (nonLatin ? CHARS_PER_TOKEN.nonLatin : CHARS_PER_TOKEN.latin));
}

/** The prompt's ceilings as one paragraph, built from the plan so the words and the numbers are the same. */
export function ceilingsText(part: 'core' | 'intelligence' = 'core'): string {
  const n = planCount;
  const head = `Length: a reply that runs long is cut off and lost, so keep to these ceilings. Every quote is at most ${QUOTE_WORDS} words, the shortest exact span that shows the point; every text is one short sentence.`;
  if (part === 'intelligence') {
    return [
      head,
      `topInsights at most ${n('topInsights')}, recruiterSignals at most ${n('recruiterSignals')}, each performance list at most ${n('performance')}, hiringRisks at most ${n('hiringRisks')}, recommendations at most ${n('recommendations')}, likelyQuestions at most ${n('likelyQuestions')}, recommendedStories at most ${n('recommendedStories')}, specificImprovements at most ${n('specificImprovements')}.`,
      'Fewer is better: a list the transcript does not support is empty, and a point is written once, in the most specific list.',
    ].join(' ');
  }
  return [
    head,
    `overview at most ${planChars('overview')} characters, questionsAsked at most ${planChars('questionsAsked')}, terms at most ${planChars('terms')}.`,
    `followUpItems at most ${n('followUpItems')} (explicit commitments and confirmed next steps first, then proposals), feedbackItems at most ${n('feedbackItems')}, factSuggestions at most ${n('factSuggestions')}.`,
    'Fewer is better: a section the transcript does not support is empty, and a point is written once, in the most specific field (a commitment in followUpItems, a reaction in feedbackItems, a figure or logistic in terms), never again elsewhere.',
  ].join(' ');
}

/**
 * Output Efficiency: the share of what the model wrote that is in the finished debrief. A reply of 8,000
 * characters of which 5,200 survive reads 0.65; the rest was repeated, ungrounded or dropped. Counts only,
 * never text. The kept side is the model-written fields (code-built follow-up and feedback lines, which the
 * model is no longer asked for, are not counted), so recalled items count a little in its favour.
 */
export function outputEfficiency(replyChars: number, keptChars: number): number {
  if (replyChars <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, keptChars / replyChars)) * 100) / 100;
}
