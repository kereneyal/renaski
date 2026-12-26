import { filteredReasons, funnelCounts, funnelView, reasonsText, stageCount, FLASH_REASONS } from '../funnel';
import type { MessageKey } from '../i18n/catalog';

/*
 * What the first search did, stage by stage (Windows acceptance ONB-002), pure.
 * Read off the run's own counters (fetch-job.ts), the same ones the search
 * funnel on /runs reads (funnel.ts): postings read are never called matches,
 * and a stage that did not run says so instead of showing 0.
 */

export interface FirstSearchFunnel {
  fetched: number;
  passed: number;
  /** Passed the filters and were already stored before this search. */
  alreadyStored: number;
  stored: number;
  /** Null when AI scoring did not run in this search (paused, or no engine). */
  scored: number | null;
  matches: number | null;
  /** Stored unscored because no search could verify the place (ADR 1078). */
  placeUnverified: number;
  /** Why nothing was stored, when nothing was; null when something was, or the run failed or stopped. */
  emptyBecause: { key: MessageKey; params: Record<string, string | number> } | null;
}

export function firstSearchFunnel(stats: Record<string, unknown>): FirstSearchFunnel {
  const n = (key: string): number => (typeof stats[key] === 'number' && Number.isFinite(stats[key]) ? (stats[key] as number) : 0);
  const counts = funnelCounts(stats);
  const view = funnelView(counts);
  const fetched = stageCount(view, 'read');
  const passed = stageCount(view, 'passed');
  const stored = n('persisted');
  const scoringRan = stats.classify !== false && stats.noAiEngine !== 1;
  const filtered = filteredReasons(counts);
  let emptyBecause: FirstSearchFunnel['emptyBecause'] = null;
  if (stored === 0) {
    if (fetched === 0) emptyBecause = { key: 'qs.zero.noneRead', params: {} };
    else if (passed === 0)
      emptyBecause = { key: 'qs.zero.allFiltered', params: { n: fetched, reasons: reasonsText(filtered, { max: FLASH_REASONS }) } };
    else if (n('duplicate') >= passed) emptyBecause = { key: 'qs.zero.allKnown', params: { n: passed } };
    else emptyBecause = { key: 'qs.zero.notStored', params: { n: passed } };
  }
  return {
    fetched,
    passed,
    alreadyStored: n('duplicate'),
    stored,
    scored: scoringRan ? stageCount(view, 'scored') : null,
    matches: scoringRan ? stageCount(view, 'matches') : null,
    placeUnverified: n('placeUnverified'),
    emptyBecause,
  };
}
