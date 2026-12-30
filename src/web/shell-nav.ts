/*
 * The Career Flightpath's map (ADR 1054): five primary areas, Manage and
 * Settings beside them, and every page of the dashboard in exactly one area.
 * Pure, and the only place the shape of the menu is written: the sidebar, the
 * phone's bottom bar, the section strip and the Manage hub all read it, so a
 * page cannot be in one and lost from another. Tested in shell-nav.test.ts,
 * which also holds every destination the old menu had.
 */

import type { MessageKey } from '../i18n/catalog';

/** What a page tells the layout it is: a section of an area. */
export type NavKey =
  | 'today'
  | 'followUps'
  | 'assistant'
  | 'digest'
  | 'notifications'
  | 'jobs'
  | 'discover'
  | 'board'
  | 'applications'
  | 'savedSearches'
  | 'targets'
  | 'companies'
  | 'research'
  | 'compensation'
  | 'contacts'
  | 'duplicates'
  | 'career'
  | 'claims'
  | 'resumes'
  | 'target'
  | 'letter'
  | 'answers'
  | 'linkedin'
  | 'interviews'
  | 'speakappInbox'
  | 'stories'
  | 'offers'
  | 'progress'
  | 'insights'
  | 'manage'
  | 'approvals'
  | 'sources'
  | 'discovery'
  | 'runs'
  | 'ai'
  | 'activity'
  | 'screen'
  | 'settings'
  | 'help';

export type PrimaryArea = 'today' | 'opportunities' | 'myCareer' | 'interviews' | 'progress';
export type AreaKey = PrimaryArea | 'manage';

export interface NavSection {
  key: NavKey;
  href: string;
  /** Its name on the strip and the hub, read at render in the language of the request. */
  label: MessageKey;
}

export interface NavArea {
  key: AreaKey;
  /** Where the area opens. */
  href: string;
  label: MessageKey;
  sections: readonly NavSection[];
}

const section = (key: NavKey, href: string, label: MessageKey): NavSection => ({ key, href, label });

const TODAY: NavArea = {
  key: 'today',
  href: '/',
  label: 'nav.today',
  sections: [
    section('today', '/', 'nav.today'),
    section('assistant', '/assistant', 'nav.assistant'),
    section('followUps', '/follow-ups', 'nav.followUps'),
    section('notifications', '/notifications', 'nav.notifications'),
    section('digest', '/digest', 'nav.digest'),
  ],
};

const OPPORTUNITIES: NavArea = {
  key: 'opportunities',
  href: '/jobs',
  label: 'nav.opportunities',
  sections: [
    section('jobs', '/jobs', 'nav.jobs'),
    section('discover', '/discover', 'nav.discover'),
    section('board', '/board', 'nav.board'),
    section('applications', '/applications', 'nav.applications'),
    section('savedSearches', '/saved-searches', 'nav.savedSearches'),
    section('targets', '/targets', 'nav.targets'),
    section('companies', '/companies', 'nav.companies'),
    section('research', '/research', 'nav.research'),
    section('compensation', '/compensation', 'nav.compensation'),
    section('contacts', '/contacts', 'nav.contacts'),
    section('duplicates', '/duplicates', 'nav.duplicates'),
  ],
};

/** Career Master and the verified record stand side by side and stay two things (ADR 1039, 1054). */
const MY_CAREER: NavArea = {
  key: 'myCareer',
  href: '/career',
  label: 'nav.myCareer',
  sections: [
    section('career', '/career', 'nav.career'),
    section('claims', '/claims', 'nav.claims'),
    section('resumes', '/resumes', 'nav.resumes'),
    section('target', '/target', 'nav.target'),
    section('letter', '/letter', 'nav.letter'),
    section('answers', '/answers', 'nav.answers'),
    section('linkedin', '/linkedin', 'nav.linkedin'),
  ],
};

const INTERVIEWS: NavArea = {
  key: 'interviews',
  href: '/interviews',
  label: 'nav.interviews',
  sections: [
    section('interviews', '/interviews', 'interviews.tab.rounds'),
    section('speakappInbox', '/interviews/speakapp', 'nav.speakappInbox'),
    section('stories', '/interviews/stories', 'interviews.tab.stories'),
    section('offers', '/offers', 'interviews.tab.offers'),
  ],
};

const PROGRESS: NavArea = {
  key: 'progress',
  href: '/progress',
  label: 'nav.progress',
  sections: [section('progress', '/progress', 'nav.progress'), section('insights', '/insights', 'nav.insights')],
};

const MANAGE: NavArea = {
  key: 'manage',
  href: '/manage',
  label: 'nav.manage',
  sections: [
    section('manage', '/manage', 'nav.manage'),
    section('approvals', '/approvals', 'nav.approvals'),
    section('sources', '/sources', 'nav.sources'),
    section('discovery', '/discovery', 'nav.discovery'),
    section('runs', '/runs', 'nav.runs'),
    section('ai', '/ai', 'nav.ai'),
    section('activity', '/activity', 'nav.activity'),
    section('screen', '/screen', 'nav.screen'),
    section('settings', '/settings', 'nav.settings'),
    section('help', '/help', 'nav.help'),
  ],
};

/** The five areas, in the order they are read, on every screen size. */
export const PRIMARY_AREAS: readonly NavArea[] = [TODAY, OPPORTUNITIES, MY_CAREER, INTERVIEWS, PROGRESS];

/** Everything else: the machine, the logs and the settings, a step away from the work. */
export const MANAGE_AREA: NavArea = MANAGE;

/** Settings keeps its own way in beside Manage: it is the page people come back to. */
export const SETTINGS_LINK: NavSection = section('settings', '/settings', 'nav.settings');

/** The Help Center sits beside Settings in the sidebar foot: a step away, always in reach (guidance MVP). */
export const HELP_LINK: NavSection = section('help', '/help', 'nav.help');

const ALL_AREAS: readonly NavArea[] = [...PRIMARY_AREAS, MANAGE];

/** The area a page belongs to; a page with no `active` (the wizard) belongs to none. */
export function areaOf(active: NavKey | undefined): NavArea | null {
  if (active === undefined) return null;
  return ALL_AREAS.find((area) => area.sections.some((s) => s.key === active)) ?? null;
}

/** An area's sections as this install shows them: Screening exists only in employer mode (ADR 0049). */
export function sectionsOf(area: NavArea, flags: { employerMode: boolean }): NavSection[] {
  return area.sections.filter((s) => s.key !== 'screen' || flags.employerMode);
}

/**
 * How a primary link says "you are here": `page` on the area's own first page,
 * `true` on another page inside it, nothing elsewhere.
 */
export function areaCurrent(area: NavArea, active: NavKey | undefined): 'page' | 'true' | undefined {
  if (areaOf(active)?.key !== area.key) return undefined;
  return area.sections[0]?.key === active ? 'page' : 'true';
}
