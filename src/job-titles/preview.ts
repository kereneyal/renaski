import { baseFilterReason, dealBreakerIn, excludedTerm, titleHasKeyword, type FilterProfile, type FilterReason } from '../filter';
import { titleGate, type TitleGateResult } from './gate';

/*
 * "Test a job title" on the search editor: what the base filter makes of a
 * title, search by search. Pure, and the production filter itself —
 * `baseFilterReason` decides, and `titleGate` (the function it asks) says
 * which title or variation let the posting through. Nothing is fetched,
 * stored or sent to a model. Only the title is known, so the place gates
 * stay open: a real posting can still be turned away by where it is.
 */

export interface PreviewSearch {
  id: number;
  name: string;
  active: boolean;
  profile: FilterProfile;
}

export interface PreviewRow {
  id: number;
  name: string;
  active: boolean;
  accepted: boolean;
  reason: FilterReason | null;
  gate: TitleGateResult;
  excluded: string | null;
  dealBreaker: string | null;
  /** Under strict matching, a core skill the title names that did not count. */
  skillIgnored: string | null;
}

export interface TitlePreview {
  title: string;
  rows: PreviewRow[];
  /** Whether the running searches together keep it: any one is enough (ADR 0028). Null with none running. */
  kept: boolean | null;
}

/** The longest title the preview reads. */
export const PREVIEW_TITLE_MAX = 200;

export function previewTitle(rawTitle: string, searches: readonly PreviewSearch[]): TitlePreview {
  const title = rawTitle.trim().slice(0, PREVIEW_TITLE_MAX);
  const job = { title, location: '', workplace: 'UNKNOWN' as const, countries: [], regions: [], description: null };
  const rows = searches.map((s): PreviewRow => {
    const reason = baseFilterReason(job, s.profile);
    const gate = titleGate(title, s.profile);
    return {
      id: s.id,
      name: s.name,
      active: s.active,
      accepted: reason === null,
      reason,
      gate,
      excluded: excludedTerm(title, s.profile),
      dealBreaker: dealBreakerIn(job, s.profile.dealBreakers ?? []),
      skillIgnored: gate.mode === 'strict' ? (s.profile.stackRequired.find((k) => titleHasKeyword(title.toLowerCase(), k)) ?? null) : null,
    };
  });
  const running = rows.filter((r) => r.active);
  return { title, rows, kept: running.length === 0 ? null : running.some((r) => r.accepted) };
}
