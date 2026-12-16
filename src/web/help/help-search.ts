/*
 * The Help Center 2.0 search & category filtering — pure, tested. Matches a
 * query against a guide's title, summary, objectives, prerequisites, steps
 * (title, text, detail, uiPath), practical example, expected results,
 * troubleshooting, tips, and video chapters, case-insensitively; an empty
 * query keeps every guide, so the list renders without JavaScript.
 */
import type { Guide, GuideCategory } from './guides';
import { GUIDE_CATEGORIES } from './guides';

export interface GuideFilterOptions {
  query?: string;
  category?: string;
}

export function isGuideCategory(value: string | undefined): value is GuideCategory {
  return Boolean(value && (GUIDE_CATEGORIES as readonly string[]).includes(value));
}

function guideSearchCorpus(g: Guide): string {
  const parts: string[] = [
    g.id,
    g.category,
    g.kind,
    g.title,
    g.summary,
    ...g.objectives,
    ...g.prerequisites,
    ...g.steps.flatMap((s) => [s.title, s.text, s.detail, s.uiPath, s.highlight ?? '']),
    g.example.title,
    g.example.scenario,
    g.example.input,
    g.example.outcome,
    ...g.expectedResults,
    ...g.troubleshooting.flatMap((t) => [t.mistake, t.fix]),
    ...g.tips,
    ...(g.video ? g.video.chapters.map((c) => c.label) : []),
  ];
  return parts.join(' ').toLowerCase();
}

export function searchGuides(guides: readonly Guide[], query: string): Guide[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...guides];
  const terms = q.split(/\s+/).filter(Boolean);
  return guides.filter((g) => {
    const hay = guideSearchCorpus(g);
    return terms.every((term) => hay.includes(term));
  });
}

export function filterGuides(
  guides: readonly Guide[],
  queryOrOptions?: string | GuideFilterOptions,
): Guide[] {
  const options: GuideFilterOptions =
    typeof queryOrOptions === 'string'
      ? { query: queryOrOptions }
      : (queryOrOptions ?? {});

  const category = isGuideCategory(options.category) ? options.category : undefined;
  const byCategory = category
    ? guides.filter((g) => g.category === category)
    : [...guides];

  return searchGuides(byCategory, options.query ?? '');
}
