/*
 * The Getting Started checklist — pure, tested. It reflects real feature-state
 * (an engine configured, a search set up, a place chosen, jobs fetched, matches
 * scored), not hand-ticked boxes, so a step is done because the work is done.
 * The Help route reads these cheap signals WITHOUT the engine probe, so opening
 * Help spawns no process (as Today avoids welcome-facts for the same reason).
 */
import type { MessageKey } from '../../i18n/catalog';

export interface StartState {
  /** An AI engine is configured (not necessarily reachable — reachability needs a probe we avoid here). */
  aiConfigured: boolean;
  profileReady: boolean;
  placeSet: boolean;
  jobsFetched: boolean;
  matchesReviewed: boolean;
  /** The person finished or skipped the wizard. */
  setupComplete: boolean;
}

export interface StartItem {
  key: string;
  label: MessageKey;
  done: boolean;
  href: string;
  hrefLabel: MessageKey;
}

export function gettingStartedItems(s: StartState): StartItem[] {
  return [
    { key: 'ai', label: 'help.start.ai', done: s.aiConfigured, href: '/welcome?step=ai', hrefLabel: 'help.start.go.ai' },
    { key: 'profile', label: 'help.start.profile', done: s.profileReady, href: '/settings?tab=profile', hrefLabel: 'help.start.go.profile' },
    { key: 'place', label: 'help.start.place', done: s.placeSet, href: '/settings?tab=profile', hrefLabel: 'help.start.go.place' },
    { key: 'fetch', label: 'help.start.fetch', done: s.jobsFetched, href: '/progress', hrefLabel: 'help.start.go.fetch' },
    { key: 'matches', label: 'help.start.matches', done: s.matchesReviewed, href: '/jobs', hrefLabel: 'help.start.go.matches' },
  ];
}

export interface StartProgress {
  done: number;
  total: number;
  percent: number;
  complete: boolean;
}

export function startProgress(items: readonly StartItem[]): StartProgress {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100), complete: done === total };
}
