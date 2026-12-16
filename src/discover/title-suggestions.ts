import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import {
  normalizeTitleText,
  suggestTitleVariationsDeterministic,
  type DeterministicSuggestions,
} from './titles';

/*
 * Explicit on-demand job-title variation suggestions for Job Discovery.
 *
 * Rules:
 * - Invoked ONLY when the user explicitly clicks "Suggest title variations".
 * - Never runs during manual discovery searches.
 * - Falls back gracefully to deterministic variations when no AI provider is
 *   configured or when the AI call fails.
 * - Never auto-approves suggestions; the user must explicitly review and approve.
 */

export interface TitleSuggestionInput {
  seedRole: string;
  careerRoles?: readonly string[];
  careerSummary?: string | null;
}

export interface TitleSuggestionsResult extends DeterministicSuggestions {
  source: 'ai' | 'deterministic';
  model: string | null;
}

export function buildTitleSuggestionsPrompt(input: {
  seedRole: string;
  careerSummary?: string | null;
}): { system: string; user: string } {
  const system = [
    'You suggest realistic English job-title variations and exclusion terms for a candidate configuring a deterministic job discovery profile.',
    '',
    'Rules:',
    '- Return 5 to 10 realistic English job titles that companies use on ATS career boards for the role in ROLE SEED and CAREER CONTEXT.',
    '- Include common seniority or phrasing variations (e.g. "VP Product", "VP of Product", "Head of Product", "Director of Product", "Group Product Manager") appropriate to the role.',
    '- You may include at most two wildcard patterns using `*` for 0-3 intervening words (e.g. "Director * Product").',
    '- Also return 3 to 6 short exclusion terms that prevent common false-positive matches (e.g. "Marketing", "Designer", "Project Manager", "Intern").',
    '- Keep every phrase concise (1 to 5 words) and in English.',
    '- Return raw JSON matching: { "included": ["..."], "excluded": ["..."] }',
    '',
    untrustedDirective(),
  ].join('\n');

  const user = [
    fence('ROLE SEED', input.seedRole.trim() || '(none)'),
    '',
    fence('CAREER CONTEXT', (input.careerSummary ?? '').trim() || '(none)'),
  ].join('\n');

  return { system, user };
}

const TitleSuggestionsReplySchema = z.object({
  included: z.array(z.string().min(1).max(80)).min(1).max(20),
  excluded: z.array(z.string().min(1).max(60)).default([]),
});

export function parseTitleSuggestions(text: string): ParseResult<z.infer<typeof TitleSuggestionsReplySchema>> {
  const raw = extractJson(text);
  if (raw === null) return jsonFailure(text);
  const parsed = TitleSuggestionsReplySchema.safeParse(raw);
  if (!parsed.success) return jsonFailure(text);
  return { ok: true, data: parsed.data };
}

function mergeUniquePhrases(primary: readonly string[], secondary: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, secondary]) {
    for (const item of list) {
      const clean = item.replace(/\s+/g, ' ').trim();
      const key = normalizeTitleText(clean, true);
      if (clean.length > 0 && key.length > 0 && !seen.has(key)) {
        seen.add(key);
        out.push(clean);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

export async function suggestTitleVariations(
  input: TitleSuggestionInput,
  ai?: Pick<AiRuntime, 'complete' | 'unparsed'> | null,
): Promise<TitleSuggestionsResult> {
  const det = suggestTitleVariationsDeterministic(input.seedRole, input.careerRoles ?? []);
  const seed = input.seedRole.trim() || (input.careerRoles?.[0]?.trim() ?? '');
  if (!seed) {
    return { ...det, source: 'deterministic', model: null };
  }

  let runtime: Pick<AiRuntime, 'complete' | 'unparsed'> | null = ai ?? null;
  if (runtime === null && ai === undefined) {
    try {
      runtime = await getAiRuntime();
    } catch {
      runtime = null;
    }
  }

  if (!runtime) {
    return { ...det, source: 'deterministic', model: null };
  }

  const contextSummary = [
    ...(input.careerRoles ?? []).slice(0, 8),
    input.careerSummary ?? '',
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 1_500);

  const { system, user } = buildTitleSuggestionsPrompt({
    seedRole: seed,
    careerSummary: contextSummary || null,
  });

  try {
    const answer = await askForJson(
      runtime,
      {
        system,
        user,
        maxTokens: 800,
        label: 'discover-titles',
        role: 'classifier',
        timeoutMs: 25_000,
        singleAttempt: true,
      },
      (text) => parseTitleSuggestions(text),
      { source: 'discover-titles' },
    );

    if (!answer) {
      return { ...det, source: 'deterministic', model: null };
    }

    return {
      included: mergeUniquePhrases([seed, ...answer.data.included], det.included, 16),
      excluded: mergeUniquePhrases(answer.data.excluded, det.excluded, 10),
      source: 'ai',
      model: answer.model,
    };
  } catch {
    return { ...det, source: 'deterministic', model: null };
  }
}
