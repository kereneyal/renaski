/*
 * The wizard's last screen, "Ready to work": what setup produced, one row per
 * thing the search runs on, each with the page that changes it. Derived from
 * data like the steps (welcome-steps.ts) — a row is set when the thing exists.
 * Pure; the route gathers the facts. Tested in welcome-ready.test.ts.
 */
import { t } from '../i18n/t';

export interface ReadyFacts {
  /** The engine that answers first, by its label; null when none is usable. */
  engine: string | null;
  /** The primary search; null when there is none. */
  profile: { name: string; roles: string[]; stack: string[]; ready: boolean } | null;
  /** Where it hunts, already worded (country and arrangement names). */
  places: string[];
  workplace: string[];
  resumes: number;
  /** Career Master achievements the person confirmed (ADR 1039). */
  achievements: number;
  sourcesOn: number;
  scored: number;
  matches: number;
  watchOn: boolean;
}

export type ReadyRowKey = 'ai' | 'profile' | 'places' | 'resumes' | 'career' | 'sources' | 'matches' | 'watch';

export interface ReadyRow {
  key: ReadyRowKey;
  /** Set up: a check mark. Not yet: a hollow mark and the row's link reads as the way to do it. */
  ok: boolean;
  label: string;
  value: string;
  href: string;
}

const MAX_LISTED = 4;

/** "a, b, c, d +2" — a row stays one line. */
function listed(items: string[]): string {
  if (items.length <= MAX_LISTED) return items.join(', ');
  return t('welcome.ready.more', { list: items.slice(0, MAX_LISTED).join(', '), n: items.length - MAX_LISTED });
}

export function readyRows(f: ReadyFacts): ReadyRow[] {
  const p = f.profile;
  const hunts = p ? [...p.roles, ...p.stack] : [];
  const where = [...f.places, ...f.workplace];
  return [
    {
      key: 'ai',
      ok: f.engine !== null,
      label: t('welcome.ready.ai'),
      value: f.engine ?? t('welcome.ready.ai.none'),
      href: '/settings?tab=ai',
    },
    {
      key: 'profile',
      ok: p !== null && p.ready,
      label: t('welcome.ready.profile'),
      value: p === null ? t('welcome.ready.profile.none') : hunts.length > 0 ? `${p.name}: ${listed(hunts)}` : p.name,
      href: '/settings?tab=profile',
    },
    {
      key: 'places',
      ok: f.places.length > 0,
      label: t('welcome.ready.places'),
      value: where.length > 0 ? listed(where) : t('welcome.ready.places.anywhere'),
      href: '/settings?tab=profile',
    },
    {
      key: 'resumes',
      ok: f.resumes > 0,
      label: t('welcome.ready.resumes'),
      value: f.resumes > 0 ? t('welcome.ready.count', { n: f.resumes }) : t('welcome.ready.resumes.none'),
      href: '/resumes',
    },
    {
      key: 'career',
      ok: f.achievements > 0,
      label: t('welcome.ready.career'),
      value: f.achievements > 0 ? t('welcome.ready.count', { n: f.achievements }) : t('welcome.ready.career.none'),
      href: '/career',
    },
    {
      key: 'sources',
      ok: f.sourcesOn > 0,
      label: t('welcome.ready.sources'),
      value: t('welcome.ready.count', { n: f.sourcesOn }),
      href: '/companies',
    },
    {
      key: 'matches',
      ok: f.scored > 0,
      label: t('welcome.ready.matches'),
      value: t('welcome.ready.matches.value', { scored: f.scored, matches: f.matches }),
      href: '/jobs',
    },
    {
      key: 'watch',
      ok: f.watchOn,
      label: t('welcome.ready.watch'),
      value: f.watchOn ? t('welcome.ready.watch.on') : t('welcome.ready.watch.off'),
      href: '/settings?tab=profile#schedule',
    },
  ];
}
