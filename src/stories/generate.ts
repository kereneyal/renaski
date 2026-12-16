import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import type { CareerItemRecord } from '../career/store';
import { COMPETENCIES, cleanCompetencies, type Competency } from './competencies';

export interface MinimalClaim { id: number; canonicalText: string }

const DEDUP_STOPWORDS = new Set(['a','an','the','and','or','in','at','by','for','with','to','of','my','our','i','we','it','this','that','was','is','are','be','been','have','had','has','from','as','its']);
const DEDUP_THRESHOLD = 0.5;
const MAX_CLAIM_LINKS = 5;

function titleWords(title: string): Set<string> {
  return new Set(
    title.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
      .filter((w) => w.length >= 3 && !DEDUP_STOPWORDS.has(w)),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const w of a) { if (b.has(w)) intersection++; }
  return intersection / (a.size + b.size - intersection);
}

function isDuplicateTitle(candidate: string, existing: readonly string[]): boolean {
  const cw = titleWords(candidate);
  return existing.some((e) => jaccardSimilarity(cw, titleWords(e)) >= DEDUP_THRESHOLD);
}

function claimWords(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3 && !DEDUP_STOPWORDS.has(w));
}

function storyNarrative(draft: Omit<GeneratedStoryDraft, 'claimIds'>): string {
  return [draft.title, draft.situation, draft.challenge, draft.task, draft.action, draft.result, draft.lessons]
    .filter(Boolean).join(' ');
}

export function linkClaimsToStory(draft: Omit<GeneratedStoryDraft, 'claimIds'>, claims: readonly MinimalClaim[]): number[] {
  const narrative = storyNarrative(draft).toLowerCase();
  const matched: Array<{ id: number; overlap: number }> = [];
  for (const claim of claims) {
    const words = claimWords(claim.canonicalText);
    if (words.length === 0) continue;
    const present = words.filter((w) => narrative.includes(w)).length;
    if (present / words.length >= 0.6) matched.push({ id: claim.id, overlap: present / words.length });
  }
  matched.sort((a, b) => b.overlap - a.overlap);
  return matched.slice(0, MAX_CLAIM_LINKS).map((m) => m.id);
}

/*
 * AI-powered story generation for the Story Bank.
 *
 * Rules:
 * - Career Master item texts are fenced: they come from user uploads / pastes.
 * - Existing story titles are fenced (user-entered data).
 * - The model discovers candidates and fills full STAR fields.
 * - Every careerItemId it names must exist in the confirmed usable set.
 * - Numbers in the draft rest only on the evidence the item text states.
 * - Nothing is stored until the person reviews and saves.
 */

export interface GeneratedStoryDraft {
  title: string;
  situation: string | null;
  challenge: string | null;
  task: string | null;
  action: string | null;
  result: string | null;
  lessons: string | null;
  competencies: Competency[];
  careerItemIds: number[];
  claimIds: number[];
}

const MAX_ITEMS = 60;
const MAX_EXISTING = 40;
const TARGET_STORIES = '5–10';

function evidenceBlock(items: readonly CareerItemRecord[]): string {
  if (items.length === 0) return '(no verified Career Master items)';
  return items
    .slice(0, MAX_ITEMS)
    .map((i) => {
      const where = [i.role, i.employer].filter(Boolean).join(' at ');
      return `- [E${i.id}] (${i.kind}${where ? `, ${where}` : ''}) ${i.text}`;
    })
    .join('\n');
}

function existingBlock(titles: readonly string[]): string {
  if (titles.length === 0) return '(none yet)';
  return titles
    .slice(0, MAX_EXISTING)
    .map((t) => `- ${t}`)
    .join('\n');
}

export function buildGenerateStoriesPrompt(
  items: readonly CareerItemRecord[],
  existingTitles: readonly string[],
): { system: string; user: string } {
  const competencyList = COMPETENCIES.join(', ');

  const system = [
    `You generate ${TARGET_STORIES} structured interview stories for a candidate from their verified Career Master evidence.`,
    '',
    'Rules:',
    '- Use ONLY the facts, numbers, and employer names present in CAREER EVIDENCE. Never invent metrics, percentages, dollar figures, or employer names.',
    '- Skip items whose evidence does not support a meaningful story (a plan, a goal, a list of skills).',
    '- Do not duplicate any story in EXISTING STORIES (by theme or substance, even if the title differs).',
    '- Cover diverse competencies: aim for leadership, business impact, problem-solving, delivery, and growth where evidence exists.',
    '- Leave `situation`, `challenge`, `task`, `action`, `result`, and `lessons` null when the evidence does not state them; never invent.',
    '- `result` must be filled: skip the story if the evidence gives no outcome at all.',
    '- `action` must be filled in the first person ("I …", "My …") or be null; never use "we" for the whole action.',
    '- `careerItemIds` must list only the [E…] ids from CAREER EVIDENCE that this story directly uses.',
    `- \`competencies\` must be a subset of: ${competencyList}`,
    '',
    'Return raw JSON: an array of story objects.',
    'Each object has these string-or-null fields: title, situation, challenge, task, action, result, lessons.',
    'Plus: competencies (string array), careerItemIds (integer array).',
    '',
    untrustedDirective(),
  ].join('\n');

  const user = [
    fence('CAREER EVIDENCE', evidenceBlock(items)),
    '',
    fence('EXISTING STORIES', existingBlock(existingTitles)),
  ].join('\n');

  return { system, user };
}

const GeneratedStorySchema = z.object({
  title: z.string().min(1),
  situation: z.string().nullable().optional(),
  challenge: z.string().nullable().optional(),
  task: z.string().nullable().optional(),
  action: z.string().nullable().optional(),
  result: z.string().nullable().optional(),
  lessons: z.string().nullable().optional(),
  competencies: z.array(z.string()).default([]),
  careerItemIds: z.array(z.number().int()).default([]),
});

const GeneratedStoriesReplySchema = z.array(GeneratedStorySchema);

type RawGeneratedStory = z.infer<typeof GeneratedStorySchema>;

export function parseGeneratedStories(text: string): ParseResult<RawGeneratedStory[]> {
  // extractJson only finds {...} — for an array reply also try the [...] span.
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  let parsed: unknown = null;
  if (start !== -1 && end !== -1 && end > start) {
    try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { /* fall through */ }
  }
  if (parsed === null) parsed = extractJson(text);
  if (parsed === null) return jsonFailure(text);
  const result = GeneratedStoriesReplySchema.safeParse(parsed);
  if (!result.success) return jsonFailure(text);
  return { ok: true, data: result.data };
}

/** Remove item ids the caller did not confirm as usable, clean competencies, drop stories with no result.
 *  Also deduplicates within the batch and against existingTitles (Jaccard ≥ 0.5), and links verified claims. */
export function groundGeneratedStories(
  raw: readonly RawGeneratedStory[],
  validItemIds: ReadonlySet<number>,
  existingTitles: readonly string[] = [],
  claims: readonly MinimalClaim[] = [],
): GeneratedStoryDraft[] {
  const out: GeneratedStoryDraft[] = [];
  const seenTitles: string[] = [...existingTitles];
  for (const r of raw) {
    const result = r.result?.trim() || null;
    if (!result) continue;
    const careerItemIds = r.careerItemIds.filter((id) => validItemIds.has(id));
    if (careerItemIds.length === 0) continue;
    const title = r.title.trim();
    if (isDuplicateTitle(title, seenTitles)) continue;
    const draft = {
      title,
      situation: r.situation?.trim() || null,
      challenge: r.challenge?.trim() || null,
      task: r.task?.trim() || null,
      action: r.action?.trim() || null,
      result,
      lessons: r.lessons?.trim() || null,
      competencies: cleanCompetencies(r.competencies),
      careerItemIds,
    };
    seenTitles.push(title);
    out.push({ ...draft, claimIds: linkClaimsToStory(draft, claims) });
  }
  return out;
}

export async function draftGeneratedStories(
  items: readonly CareerItemRecord[],
  existingTitles: readonly string[],
  claims: readonly MinimalClaim[] = [],
  ai?: AiRuntime,
): Promise<GeneratedStoryDraft[]> {
  const runtime = ai ?? await getAiRuntime();
  const { system, user } = buildGenerateStoriesPrompt(items, existingTitles);
  const validIds = new Set(items.map((i) => i.id));

  const result = await askForJson(
    runtime,
    { system, user, maxTokens: 8_000, label: 'interview-story-generate', role: 'resume', timeoutMs: 180_000 },
    (text) => parseGeneratedStories(text),
    { source: 'generate-stories' },
  );

  if (!result) return [];
  return groundGeneratedStories(result.data, validIds, existingTitles, claims);
}
