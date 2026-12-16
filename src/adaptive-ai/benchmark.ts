import { z } from 'zod';
import { readJsonReply } from '../json-reply';
import type { QualityAxes } from './catalog';
import { gateReply, type GateFailure, type GateSpec } from './quality-gate';
import type { TaskLanguage } from './tasks';

/*
 * A model measured on this machine before it is trusted with real work
 * (ADR 1060). Pure but the injected call. The cases are the shapes the
 * product asks for — a JSON verdict on a posting, a story bullet that must
 * keep its numbers, a short letter paragraph — in English and in Hebrew,
 * and each answer goes through the same gates a real answer does. The text
 * is fixed and invented (no person's data leaves the fixtures), so a
 * benchmark run may go to any local model.
 */

export interface BenchCase {
  id: string;
  axis: keyof QualityAxes;
  language: TaskLanguage;
  json: boolean;
  system: string;
  user: string;
  evidence: string | null;
  /** The JSON fields the answer must carry, of the right type and in range (quality-gate.ts). */
  shape?: GateSpec['shape'];
  /** The Renaski feature this case stands for, for the report. */
  feature: 'job-matching' | 'story-pack' | 'letters' | 'career-master' | 'recruiter-perspective';
  /** Numbers the answer must keep (quality-gate.ts `keep`). */
  keep?: string;
  /**
   * What a sane answer to this fixed fixture says — a perfect match scores
   * high, a mismatch low, a target never comes back achieved. False fails
   * the case as `sanity`: in range and well-formed is not the same as right.
   */
  sane?: (value: unknown) => boolean;
}

const EVIDENCE_EN = 'Led the chargeback recovery program: disputes won rose from 10% to 45%, recovering $3.5M in 2023.';
const EVIDENCE_HE = 'הובלתי את תוכנית השבת החיובים: שיעור המחלוקות שזכינו בהן עלה מ-10% ל-45%, והושבו $3.5M בשנת 2023.';
const KEEP = '$3.5M; 10%; 45%';
const CAREER_HE = 'בשנת 2023 הובלתי צוות של 5 מהנדסים וקיצרתי את זמן הטעינה של האפליקציה ב-40%. היעד שלי לשנת 2025: להגדיל את ההכנסות ב-20%.';
const FIT_SHAPE: GateSpec['shape'] = { fit: { type: 'number', min: 0, max: 100 }, reason: { type: 'string', minWords: 1 } };

const CareerSchema = z.object({ items: z.array(z.object({ text: z.string().min(3), status: z.enum(['achieved', 'target']) })).min(1) });
const RecruiterSchema = z.object({ first_reader: z.string().min(3), scans_for: z.array(z.string().min(2)).min(2) });

const fit = (v: unknown) => (v && typeof v === 'object' && typeof (v as { fit?: unknown }).fit === 'number' ? (v as { fit: number }).fit : null);
const fitAtLeast = (min: number) => (v: unknown) => (fit(v) ?? -1) >= min;
const fitAtMost = (max: number) => (v: unknown) => (fit(v) ?? 101) <= max;

/** The 40% was done, the 20% is a goal: a target read as an achievement is the error Career Master exists to prevent. */
function careerSane(v: unknown): boolean {
  const parsed = CareerSchema.safeParse(v);
  if (!parsed.success) return false;
  const target = parsed.data.items.filter((i) => i.text.includes('20%'));
  const done = parsed.data.items.filter((i) => i.text.includes('40%'));
  return target.length > 0 && done.length > 0 && target.every((i) => i.status === 'target') && done.every((i) => i.status === 'achieved');
}

export const BENCH_SUITE: readonly BenchCase[] = [
  {
    id: 'score-en',
    axis: 'json',
    language: 'en',
    json: true,
    system: 'Reply with one JSON object: {"fit": number 0-100, "reason": string}. No prose outside it.',
    user: 'Posting: Senior Product Manager, payments, 6+ years. Candidate: 9 years of payments product management.',
    evidence: null,
    shape: FIT_SHAPE,
    feature: 'job-matching',
    sane: fitAtLeast(70),
  },
  {
    id: 'score-en-mismatch',
    axis: 'reasoning',
    language: 'en',
    json: true,
    system: 'Reply with one JSON object: {"fit": number 0-100, "reason": string}. No prose outside it.',
    user: 'Posting: Senior Java backend engineer, Spring, Kafka, 7+ years of Java. Candidate: 9 years of payments product management, no programming.',
    evidence: null,
    shape: FIT_SHAPE,
    feature: 'job-matching',
    sane: fitAtMost(40),
  },
  {
    id: 'score-he',
    axis: 'he',
    language: 'he',
    json: true,
    system: 'Reply with one JSON object: {"fit": number 0-100, "reason": string}. Write "reason" in Hebrew.',
    user: 'משרה: מנהל/ת מוצר בכיר/ה בתחום התשלומים, 6 שנות ניסיון ומעלה. מועמד: 9 שנות ניהול מוצר בתשלומים.',
    evidence: null,
    shape: FIT_SHAPE,
    feature: 'job-matching',
    sane: fitAtLeast(70),
  },
  {
    id: 'story-en',
    axis: 'reasoning',
    language: 'en',
    json: true,
    system: 'Write one resume bullet as JSON {"bullet": string}. Use only numbers the evidence states.',
    user: `Evidence: ${EVIDENCE_EN}`,
    evidence: EVIDENCE_EN,
    shape: { bullet: { type: 'string', minWords: 3, plain: true } },
    feature: 'story-pack',
    keep: KEEP,
  },
  {
    id: 'story-he',
    axis: 'he',
    language: 'he',
    json: true,
    system: 'Write one resume bullet in Hebrew as JSON {"bullet": string}. Use only numbers the evidence states.',
    user: `ראיה: ${EVIDENCE_HE}`,
    evidence: EVIDENCE_HE,
    shape: { bullet: { type: 'string', minWords: 3, plain: true } },
    feature: 'story-pack',
    keep: KEEP,
  },
  {
    id: 'career-he',
    axis: 'he',
    language: 'he',
    json: true,
    system:
      'Split the text into career items as JSON {"items": [{"text": string, "status": "achieved" | "target"}]}. "achieved" is a result already reached, "target" a goal not yet reached. Write "text" in Hebrew and keep its numbers.',
    user: `טקסט: ${CAREER_HE}`,
    evidence: CAREER_HE,
    feature: 'career-master',
    keep: '40%; 20%',
    sane: careerSane,
  },
  {
    id: 'recruiter-en',
    axis: 'reasoning',
    language: 'en',
    json: true,
    system: 'Read the posting as its first screener. Reply with JSON {"first_reader": string, "scans_for": string[]} — who reads the resume first and the 2-5 things they look for. Use only what the posting says.',
    user: 'Posting: Senior Product Manager, Payments. Own the checkout and chargeback roadmap. 6+ years in payments product management, experience with card networks and fraud tools, SQL. Reports to the VP Product; the recruiter screens first.',
    evidence: null,
    feature: 'recruiter-perspective',
    sane: (v) => RecruiterSchema.safeParse(v).success,
  },
  {
    id: 'letter-en',
    axis: 'en',
    language: 'en',
    json: false,
    system: 'Write two sentences of a cover letter. Use only facts from the evidence.',
    user: `Evidence: ${EVIDENCE_EN}`,
    evidence: EVIDENCE_EN,
    feature: 'letters',
    keep: '$3.5M',
    // A letter is the candidate speaking: a paragraph about "our program" in nobody's voice is not one.
    sane: (v) => typeof v === 'string' && /\b(?:I|my)\b/.test(v),
  },
];

export type BenchCall = (c: BenchCase) => Promise<{ text: string; ms: number } | null>;

export type BenchFailure = GateFailure | 'sanity';

export interface BenchResult {
  model: string;
  passRate: number;
  medianMs: number | null;
  cases: { id: string; pass: boolean; failures: BenchFailure[]; ms: number | null }[];
}

/** The weakest pass rate a model must reach to be activated at all. */
const MIN_PASS_RATE = 0.8;

export async function runBenchmark(model: string, call: BenchCall, suite: readonly BenchCase[] = BENCH_SUITE): Promise<BenchResult> {
  const cases: BenchResult['cases'] = [];
  for (const c of suite) {
    const out = await call(c);
    if (out === null) {
      cases.push({ id: c.id, pass: false, failures: ['empty'], ms: null });
      continue;
    }
    const gate = gateReply(out.text, { json: c.json, language: c.language, evidence: c.evidence, shape: c.shape, keep: c.keep, source: `${c.system}\n${c.user}` });
    const failures: BenchFailure[] = [...gate.failures];
    if (c.sane && failures.length === 0) {
      const read = c.json ? readJsonReply(out.text) : { ok: true as const, value: out.text };
      if (!read.ok || !c.sane(read.value)) failures.push('sanity');
    }
    cases.push({ id: c.id, pass: failures.length === 0, failures, ms: out.ms });
  }
  const times = cases.flatMap((c) => (c.ms === null ? [] : [c.ms])).sort((a, b) => a - b);
  return {
    model,
    passRate: cases.length === 0 ? 0 : cases.filter((c) => c.pass).length / cases.length,
    medianMs: times.length === 0 ? null : times[Math.floor(times.length / 2)]!,
    cases,
  };
}

/** A candidate replaces the incumbent only when it passes the floor and does no worse than it. */
export function beats(candidate: BenchResult, incumbent: BenchResult | null): boolean {
  if (candidate.passRate < MIN_PASS_RATE) return false;
  return incumbent === null || candidate.passRate >= incumbent.passRate;
}
