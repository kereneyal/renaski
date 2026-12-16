import type { Competency } from './competencies';

/*
 * Who sits across the table (ADR 1057). Pure, and the one place an
 * interviewer function is configured: what it likely weighs, which
 * competencies it rewards, which storytelling framework fits it first, and
 * the guidance the model reads. Everything here is a HYPOTHESIS about a
 * function, never a fact about a person — the page says so beside it. A new
 * function is a new row; the matcher, the prompt and the page read the table.
 */

export const AUDIENCES = ['hr', 'hiring_manager', 'ceo_founder', 'cto_vp_rnd', 'product_peer', 'other'] as const;
export type Audience = (typeof AUDIENCES)[number];

export const FRAMEWORKS = ['star', 'hero', 'bridge', 'future'] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface AudienceProfile {
  /** Competency → weight 1..3: what this function rewards most. */
  weights: Partial<Record<Competency, number>>;
  /** The framework tried first for a story told to this function. */
  framework: Framework;
  /** English guidance for the model: how this function listens. */
  guidance: string;
}

export const AUDIENCE_PROFILES: Record<Audience, AudienceProfile> = {
  hr: {
    weights: { communication: 3, collaboration: 3, adaptability: 2, conflict_resolution: 2, ownership: 1, mentoring: 1 },
    framework: 'star',
    guidance: 'An HR or recruiter screen listens for motivation, culture add, how the candidate works with others, clear communication and red flags. Keep jargon out, keep it short, make the personal contribution and the people side visible.',
  },
  hiring_manager: {
    weights: { ownership: 3, delivery: 3, problem_solving: 2, technical_depth: 2, collaboration: 2, leadership: 1 },
    framework: 'star',
    guidance: 'A hiring manager asks: can this person do the job on my team from week one? Lead with ownership, concrete decisions and trade-offs, delivery under real constraints, and results that map to the role\'s requirements.',
  },
  ceo_founder: {
    weights: { business_impact: 3, strategy: 3, ownership: 2, adaptability: 2, customer_focus: 2, leadership: 1 },
    framework: 'bridge',
    guidance: 'A CEO or founder listens for business impact, judgment, pace, ownership beyond the job description and fit with where the company is going. Open with the business outcome, then the path; skip implementation detail unless asked.',
  },
  cto_vp_rnd: {
    weights: { technical_depth: 3, problem_solving: 3, leadership: 2, delivery: 2, innovation: 2, mentoring: 1 },
    framework: 'hero',
    guidance: 'A CTO or VP R&D probes technical judgment: architecture choices and why, trade-offs, scale, quality, how the candidate raised the bar for others. Be precise about what the candidate personally designed or decided.',
  },
  product_peer: {
    weights: { collaboration: 3, customer_focus: 3, communication: 2, problem_solving: 2, conflict_resolution: 2 },
    framework: 'star',
    guidance: 'A product or functional peer asks: will working with this person be good? Show how disagreements were resolved, how the user or customer stayed central, and how the candidate made the people around them more effective.',
  },
  other: {
    weights: { ownership: 2, problem_solving: 2, communication: 2, delivery: 2, collaboration: 2 },
    framework: 'star',
    guidance: 'The interviewer\'s function is not known. Prepare balanced stories: clear personal contribution, a real challenge, a concrete outcome, and a lesson. Avoid assuming anything about the interviewer.',
  },
};

export function isAudience(v: string): v is Audience {
  return (AUDIENCES as readonly string[]).includes(v);
}

const ROLE_CUES: [Audience, RegExp][] = [
  ['ceo_founder', /\b(ceo|founder|co-?founder|chief executive|president|gm|general manager)\b/i],
  ['cto_vp_rnd', /\b(cto|vp r&?d|vp engineering|vp of engineering|head of engineering|head of r&?d|chief technology|architect|engineering director|director of engineering)\b/i],
  ['hr', /\b(hr|recruiter|recruiting|talent|people partner|people ops|human resources|hrbp)\b/i],
  ['product_peer', /\b(product manager|pm|designer|peer|team ?mate|engineer|developer|analyst)\b/i],
  ['hiring_manager', /\b(hiring manager|team lead|manager|head of|director|lead)\b/i],
];

const KIND_AUDIENCE: Record<string, Audience> = {
  hr: 'hr',
  screen: 'hr',
  manager: 'hiring_manager',
  technical: 'cto_vp_rnd',
  assignment: 'cto_vp_rnd',
  onsite: 'hiring_manager',
};

/**
 * The function a round most likely puts across the table: the interviewer's
 * typed role first (the person's own words), then the round's kind, else
 * `other`. `inferred` says the answer is a guess, so the page can say so.
 */
export function audienceFor(input: { interviewerRole?: string | null; interviewers?: string | null; roundKind: string }): { audience: Audience; inferred: boolean } {
  const text = [input.interviewerRole, input.interviewers].filter(Boolean).join(' ');
  for (const [audience, re] of ROLE_CUES) if (re.test(text)) return { audience, inferred: true };
  const byKind = KIND_AUDIENCE[input.roundKind];
  return byKind ? { audience: byKind, inferred: true } : { audience: 'other', inferred: true };
}

/** The competencies a function rewards, heaviest first. */
export function rewardedCompetencies(audience: Audience): Competency[] {
  const w = AUDIENCE_PROFILES[audience].weights;
  return (Object.keys(w) as Competency[]).sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0));
}
