import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import {
  DraftFieldsSchema,
  draftGroundedHeadlineAndAbout,
  type CareerMasterCandidateItem,
  type LinkedInDraftFields,
  type ParsedLinkedInProfile,
} from './model';

/*
 * Component E: Constrained Anti-AI-Slop Drafting Helper (`src/linkedin/draft.ts`).
 * Triggered ONLY on explicit user click ("Draft Headline & About").
 *
 * Guardrails:
 * 1. Feeds the LLM ONLY verified facts from Career Master (`usableAsResumeFact`).
 * 2. Fences the user's current LinkedIn Headline/About as untrusted external text.
 * 3. Never invents metrics or employer names.
 * 4. Embeds explicit `[Personal Touch: ...]` placeholders for personal voice.
 * 5. Falls back deterministically to `draftGroundedHeadlineAndAbout` if no AI
 *    engine is configured or reachable.
 */

export interface LinkedInDraftInput {
  currentHeadline: string;
  currentAbout: string;
  evidence: readonly {
    id: number | string;
    kind: string;
    text: string;
    employer: string | null;
    role: string | null;
  }[];
}

export interface LinkedInDraftResult extends LinkedInDraftFields {
  model: string;
}

const MAX_EVIDENCE = 40;

function evidenceBlock(evidence: LinkedInDraftInput['evidence']): string {
  if (evidence.length === 0) {
    return '(no verified Career Master items yet — do NOT invent any metrics, employers, or achievements; use [Personal Touch: ...] placeholders where concrete metrics belong)';
  }
  return evidence
    .slice(0, MAX_EVIDENCE)
    .map((e) => {
      const where = [e.role, e.employer].filter(Boolean).join(' at ');
      return `- [E${e.id}] (${e.kind}${where ? `, ${where}` : ''}) ${e.text}`;
    })
    .join('\n');
}

export function buildLinkedInDraftPrompt(input: LinkedInDraftInput): { system: string; user: string } {
  const system = [
    'You draft an authentic, senior, anti-AI-slop LinkedIn Headline and About section for a candidate.',
    'You write for the candidate to review and edit; nothing you write is published automatically.',
    '',
    'Strict Guardrails:',
    '- VERIFIED CAREER MASTER EVIDENCE is the ONLY source of truth for any metric, employer name, title, or achievement.',
    '- NEVER invent metrics, percentages, dollar figures, or employer names that do not appear in VERIFIED CAREER MASTER EVIDENCE.',
    '- Avoid generic AI cliches ("visionary", "passionate rockstar", "thrilled to", "in today\'s fast-paced world"). Keep the tone grounded, direct, and senior.',
    '- Structure the Headline as: [Seniority + Role] | [Domain / Core Specialty] | [Verified Outcome or Scope].',
    '- Structure the About section with a strong 2-line hook (under 200 chars before LinkedIn\'s "see more" cutoff), 2-3 verified outcomes citing Career Master facts, and a clear Call-to-Action (CTA) at the end.',
    '- Include explicit placeholders in brackets such as [Personal Touch: mention your favorite product/engineering principle here] so the candidate injects their personal voice.',
    '',
    'Return raw JSON with exactly these string fields:',
    '  headline — 1 line (max 220 chars)',
    '  about    — multi-paragraph plain text including at least one [Personal Touch: ...] placeholder and a closing CTA',
    untrustedDirective(),
  ].join('\n');

  const user = [
    fence('CURRENT LINKEDIN HEADLINE', input.currentHeadline.trim() || '(empty)'),
    '',
    fence('CURRENT LINKEDIN ABOUT', input.currentAbout.trim() || '(empty)'),
    '',
    'VERIFIED CAREER MASTER EVIDENCE (the ONLY facts you may attribute to the candidate):',
    evidenceBlock(input.evidence),
    '',
    'Return raw JSON only.',
  ].join('\n');

  return { system, user };
}

export function parseLinkedInDraft(text: string): ParseResult<LinkedInDraftFields> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = DraftFieldsSchema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'invalid linkedin draft response' };
}

export async function generateLinkedInDraft(
  parsed: ParsedLinkedInProfile,
  careerItems: readonly CareerMasterCandidateItem[],
  ai?: AiRuntime,
): Promise<LinkedInDraftResult> {
  const verifiedEvidence = careerItems.map((c) => ({
    id: c.id,
    kind: String(c.kind),
    text: c.text,
    employer: c.employer,
    role: c.role,
  }));

  try {
    const runtime = ai ?? (await getAiRuntime());
    const answer = await askForJson(
      runtime,
      {
        ...buildLinkedInDraftPrompt({
          currentHeadline: parsed.headline,
          currentAbout: parsed.about,
          evidence: verifiedEvidence,
        }),
        maxTokens: 1_400,
        label: 'resume-rewrite',
        role: 'resume',
        timeoutMs: 60_000,
      },
      parseLinkedInDraft,
      { source: 'linkedin-draft' },
    );
    if (answer && answer.data.headline && answer.data.about) {
      return {
        headline: answer.data.headline,
        about: answer.data.about,
        model: answer.model,
      };
    }
  } catch {
    // Fall back deterministically to the grounded Career Master template below
  }

  const grounded = draftGroundedHeadlineAndAbout(parsed, careerItems);
  return {
    ...grounded,
    model: 'career-master-grounded',
  };
}
