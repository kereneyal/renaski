import type { FactLike } from '../resume/facts';
import { usableExternally, type ClaimRecord } from './model';

/*
 * Verified claims as the fact gate's evidence (ADR 1006, ADR 0020). Pure.
 *
 * The gate (resume/fact-check.ts) reads CandidateFact rows: a confirmed term
 * supports a claim and its note is grounded text. A verified claim the person
 * allows outside use becomes one such row per skill it names, each carrying
 * the claim's own words, so a tailored line may say what the claim says and
 * no more. A claim with no skill is carried by its role, employer or project.
 * The person's own answers (CandidateFact) win where both name a term.
 */

const NOTE_CHARS = 600;

export function claimFacts(claims: readonly ClaimRecord[], answered: readonly FactLike[]): FactLike[] {
  const taken = new Set(answered.map((f) => f.term.trim().toLowerCase()));
  const out = new Map<string, FactLike>();
  for (const c of claims) {
    if (!usableExternally(c)) continue;
    const note = `claim #${c.id}: ${c.canonicalText}`.slice(0, NOTE_CHARS);
    const terms = c.skills.length > 0 ? c.skills : [c.role ?? c.employer ?? c.project ?? c.canonicalText.slice(0, 60)];
    for (const raw of terms) {
      const term = raw.trim().toLowerCase();
      if (!term || taken.has(term)) continue;
      const held = out.get(term);
      // One row per term; a second claim's words join the note.
      out.set(term, { term, status: 'confirmed', note: held ? `${held.note} | ${note}`.slice(0, NOTE_CHARS * 2) : note });
    }
  }
  return [...out.values()];
}
