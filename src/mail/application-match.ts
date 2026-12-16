/* Conservative, local-only ranking for a mail reply against tracked applications. */
export interface ApplicationMatchCandidate { id: number; title: string; company: string | null; }
export interface ApplicationMatch { id: number; score: number; }

const words = (value: string): Set<string> => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/**
 * A suggestion needs two shared meaningful words or an exact company mention;
 * it never chooses or updates an application itself.
 */
export function suggestApplicationMatches(subject: string, text: string, candidates: readonly ApplicationMatchCandidate[]): ApplicationMatch[] {
  const mailWords = words(`${subject} ${text}`);
  return candidates
    .map((candidate) => {
      const titleHits = [...words(candidate.title)].filter((word) => mailWords.has(word)).length;
      const companyHits = candidate.company ? [...words(candidate.company)].filter((word) => mailWords.has(word)).length : 0;
      return { id: candidate.id, score: titleHits + companyHits * 2 };
    })
    .filter((match) => match.score >= 2)
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, 3);
}
