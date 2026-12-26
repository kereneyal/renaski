/** @jsxImportSource hono/jsx */
import { isEmployerMode } from './employer-mode';
import { newerRelease, versionFlag } from './update-notice';
import { RUNNING_BUILD } from '../build-info';
import { CHANNEL } from '../update-check';
import { APP_VERSION } from '../app-version';
import { FAVICON_HREF } from './favicon';
import type { FC, PropsWithChildren } from 'hono/jsx';
import { raw } from 'hono/html';
import { Icon, type IconName } from './icons';
import { TOKENS, darkBlock, hex, rootBlock } from './tokens';
import { currentLocale, textDirection } from '../i18n/locale';
import { t } from '../i18n/t';
import { LanguageInvite, LanguageMenu } from './language-menu';
import { THEME_KEY, THEME_SWITCH_JS, ThemeSwitch } from './theme-switch';
import { browserMessagesJson } from './browser-messages';
import { HELP_LINK, MANAGE_AREA, PRIMARY_AREAS, SETTINGS_LINK, areaCurrent, areaOf, sectionsOf, type AreaKey, type NavArea, type NavKey, type NavSection } from './shell-nav';

export type { NavKey } from './shell-nav';

interface LayoutProps {
  title: string;
  /** The title is data (a job's, a resume's, a screening's own name): the tab's title says so, as `PageHeader`'s `titleIsData` does. */
  titleIsData?: boolean;
  active?: NavKey;
  /** Full-page reload interval in seconds (Progress only). */
  refresh?: number;
  /** Seconds between reloads for a browser that runs no script; a page that polls for its own changes sets this instead of `refresh`. */
  refreshWithoutScript?: number;
  /**
   * App-frame mode: cap the content column at the viewport so a flex-1 region
   * inside the page can own its scrolling (Jobs table, Applications board).
   */
  fill?: boolean;
}

/**
 * The token values live in tokens.ts (pure, contrast-tested); this is where
 * they reach the page. Semantic names only (surface / line / ink / accent /
 * ok / warn / danger / info / violet): every page styles through them via
 * tailwind.config.js, so a dark theme later is a second set of values, not a
 * component rewrite. See src/web/ui.tsx for primitives.
 */
const TOKENS_CSS = `
  ${rootBlock()}
  ${darkBlock()}
  html { color-scheme: light; }
  html[data-theme="dark"] { color-scheme: dark; }
  html, body { background-color: rgb(var(--surface)); }
  /* App shell: every scroll lives inside a pane (main, board columns).
     The window itself never scrolls — content browser extensions append
     below the frame can't drag the whole app around. */
  html, body { height: 100%; overflow: hidden; }
  ::selection { background: rgb(var(--accent) / 0.18); }
  * { scrollbar-width: thin; scrollbar-color: rgb(var(--line-strong)) transparent; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: rgb(var(--line-strong)); border-radius: 4px; }
  ::-webkit-scrollbar-thumb:hover { background: rgb(var(--ink-faint)); }
  ::-webkit-scrollbar-track { background: transparent; }
  :focus-visible { outline: 2px solid rgb(var(--accent)); outline-offset: 2px; border-radius: 4px; }
  /* A launcher shows one input mode at a time: the body of a mode whose own
     radio is not checked folds away (the radio reads "> label", so a checked
     radio inside a body cannot hold a closed mode open). A hidden control is
     still submitted; only a disabled one is not. Without :has() every mode
     stays open, as before 2.13. */
  @supports selector(:has(*)) {
    [data-ui="mode-card"]:not(:has(> label input[type="radio"]:checked)) > [data-ui="mode-body"] { display: none; }
    /* Settings, Schedule: the alert window's hours and days belong to one delivery mode,
       so they show while that mode is the chosen one and fold away otherwise. */
    [data-ui="alert-modes"]:not(:has(input[name="alertMode"][value="window"]:checked)) [data-ui="alert-window"] { display: none; }
  }
  /* A "contents" disclosure hands its summary and its body to the flex row it sits in
     (a toolbar's Filters, the Add sources buttons, a run's Details). Where the browser
     wraps the body in ::details-content, that box is the flex item, not the div inside it:
     open, it takes the full row under the buttons and lays its children out with the
     row's gap (the Jobs panel's "More…" places were glued together without it); closed, it
     leaves the flow — still in the page, so find-in-page can open it — or each closed
     disclosure would hold an empty row. A browser without the pseudo-element ignores both
     rules and the body's own basis-full / order-last classes do the job. */
  details.contents:not([open])::details-content { position: absolute; }
  details.contents[open]::details-content {
    display: flex; flex-wrap: wrap; gap: 0.375rem; flex-basis: 100%; order: 9999; min-width: 0;
  }
  /* Inline-start, not left: parked off the page's start edge, a right-to-left page
     (ADR 1007) would scroll a whole page width over to it, so it sits off the end that never scrolls. */
  .skip-link { position: absolute; inset-inline-start: -999px; top: 8px; z-index: 50; }
  .skip-link:focus { inset-inline-start: 8px; }
  /* Navigation progress (public/progress.mjs). Above the skip link, so it stays
     visible whatever is open. The transition
     matches the script's tick, making the creep continuous rather than steppy;
     reduced-motion flattens it via the global rule below. */
  #page-progress {
    position: fixed; top: 0; left: 0; z-index: 60; height: 3px; width: 100%;
    background: rgb(var(--accent)); transform: scaleX(0); transform-origin: 0 50%;
    transition: transform 120ms linear; pointer-events: none;
    /* The mark's magenta, but a hairline reads lighter than a solid
       square — the glow carries the brand colour at this thickness. */
    box-shadow: 0 0 8px rgb(var(--accent) / 0.55);
  }
  /* Data (a posting, a company, a resume line) is marked translate="no"; in a right-to-left page
     (ADR 1007) each paragraph of it takes the direction of its own first letter, so an English
     posting reads left to right and a Hebrew one right to left. A heading or a select keeps the
     page's side, so a title lines up with the rest of its header. */
  html[dir="rtl"] [translate="no"]:not(h1, h2, h3, select, option) { unicode-bidi: plaintext; }
  html[dir="rtl"] #page-progress { transform-origin: 100% 50%; }
  /* The strip scrolls on a phone; a word cut at the edge says so, and a bar would read as a second underline. */
  [data-ui="area-nav"] { scrollbar-width: none; }
  #page-progress[hidden] { display: none; }
  @media (prefers-reduced-motion: reduce) {
    /* iteration-count too: an infinite spinner at 0.01ms is not still, it is
       a repaint storm (audit 2026-09-10, A11Y-4). */
    *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
  }
`;


/** Direction contract — audited at the finish review; keep in sync with DESIGN.md. */
const DIRECTION_CONTRACT = `<!--
THESIS: A job-search console read twice a day: clear, crisp, light. The numbers lead, the chrome stays out of the way.
OWN-WORLD: Warm canvas ground (${hex(TOKENS.surface)}), white cards and a white menu, a subtle third surface (${hex(TOKENS['surface-overlay'])}) for table headers and wells, ${hex(TOKENS.line)} outlines; a type ladder of title / kpi / section / entity / body / label / meta; Inter for UI, mono reserved for machine values; Quantum Purple #7138D4 / Accent Strong #5425AB / Deep Violet #30165C are the brand (Colour System V3), with a V3 dark theme behind data-theme; green means success or health and nothing else; status speaks in tinted pills and icon tiles (blue/amber/green/violet/gray).
STORY: The user opens Today, reads the one recommended next step and what is waiting, acts on it, and looks at Progress when they want the numbers.
FIRST VIEWPORT: 240px menu of five areas left (a bottom bar of the same five on a phone); content fills the rest: title row, the one recommended action, priorities and waiting opportunities beside interviews and momentum.
FORM: Brief-pinned light ops console (Linear density, Stripe forms, GitHub tables); the brief pins the world, no seed roll.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
-->`;

/**
 * Theme (isolated development only): the stored choice — light, dark or system, set by the shell's
 * selector (theme-switch.tsx) or ?theme=light|dark|system — is applied before the first paint.
 * System follows the OS's prefers-color-scheme, live. Nothing stored: light, the default.
 * window.__rsTheme is the selector's handle: choice(), set(choice), apply().
 */
export const THEME_BOOT =
  "(function(){try{var k='" + THEME_KEY + "',d=document.documentElement,s=localStorage," +
  "q=new URLSearchParams(location.search).get('theme'),m=window.matchMedia?matchMedia('(prefers-color-scheme: dark)'):null;" +
  "function ok(v){return v==='light'||v==='dark'||v==='system'}" +
  "if(ok(q))s.setItem(k,q);" +
  "function choice(){var v=s.getItem(k);return ok(v)?v:'light'}" +
  "function apply(){var c=choice(),t=c==='system'?(m&&m.matches?'dark':'light'):c;" +
  "if(t==='dark'||s.getItem(k))d.setAttribute('data-theme',t);else d.removeAttribute('data-theme')}" +
  "apply();if(m&&m.addEventListener)m.addEventListener('change',apply);" +
  "window.__rsTheme={choice:choice,apply:apply,set:function(v){if(ok(v)){s.setItem(k,v);apply()}}}" +
  "}catch(e){}})();";

/** Quantum Awakening (splash, MOT-002): the mark wakes once per browser session, not on every page. */
const AWAKENING_JS =
  "(function(){try{var k='renaski.preview.awoken';if(sessionStorage.getItem(k))return;sessionStorage.setItem(k,'1');" +
  "document.querySelectorAll('.qs-mark').forEach(function(m){m.classList.add('qs-awakening')})}catch(e){}})();";

const PROGRESS_BOOT = `
import { init } from '/static/progress.mjs';
init();
`;

/** On a phone the strip scrolls: bring the page you are on into view, in either direction, without moving the page itself. */
const AREA_NAV_JS = `
  (function () {
    var strip = document.querySelector('[data-ui="area-nav"]');
    var here = strip && strip.querySelector('[aria-current="page"]');
    if (!here || strip.scrollWidth <= strip.clientWidth) return;
    var s = strip.getBoundingClientRect();
    var c = here.getBoundingClientRect();
    strip.scrollLeft += c.left - s.left - (s.width - c.width) / 2;
  })();
`;

export const Layout: FC<PropsWithChildren<LayoutProps>> = ({
  title,
  titleIsData = false,
  active,
  refresh,
  refreshWithoutScript,
  fill = false,
  children,
}) => (
  <>
    {/* Without the doctype the browser renders the dashboard in quirks mode —
        every <form> grew a 1em bottom margin, which is what put a form-wrapped
        button below its bare neighbour (#153). */}
    {raw('<!DOCTYPE html>')}
    <html lang={currentLocale()} dir={textDirection()}>
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {refresh && <meta http-equiv="refresh" content={String(refresh)} />}
      {/* A page that updates itself by script: without one, the whole page is loaded again instead. */}
      {refreshWithoutScript && (
        <noscript>
          <meta http-equiv="refresh" content={String(refreshWithoutScript)} />
        </noscript>
      )}
      <title translate={titleIsData ? 'no' : undefined}>{title} · {t('brand.name')}</title>
      {/* The Quantum Sphinx symbol (QS-SYM-01), the sidebar's own file; addressed by its digest (favicon.ts). */}
      <link rel="icon" type="image/svg+xml" href={FAVICON_HREF} />
      {/* The committed Tailwind build and the bundled Inter (npm run css):
          nothing on a dashboard page is fetched from a third party (2.7.0). */}
      {/* Versioned, so a browser that kept the old sheet takes the new one after an upgrade:
          a class a release added would otherwise have no rule until its cache let go. */}
      {/* Quantum Sphinx dev preview: the theme is chosen before the first paint, from the shell's
          selector or ?theme= (the preview's own localStorage key). No setting, no database; light stays the default. */}
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <link rel="stylesheet" href={`/static/tailwind.css?v=${APP_VERSION}`} />
      <style dangerouslySetInnerHTML={{ __html: TOKENS_CSS }} />
      <BrowserMessages />
    </head>
    <body class="max-w-[100vw] overflow-x-hidden bg-surface font-sans text-sm text-ink antialiased">
      {raw(DIRECTION_CONTRACT)}
      <div id="page-progress" aria-hidden="true" hidden></div>
      <a
        href="#main"
        class="skip-link rounded-md bg-action px-3 py-1.5 text-sm font-medium text-on-action"
      >
        {t('layout.skip')}
      </a>
      <div class="flex h-dvh w-full max-w-full overflow-hidden">
        <Sidebar active={active} />
        <div class="flex h-full min-w-0 flex-1 flex-col">
          <MobileBar active={active} />
          {/* The scroll box is positioned so that an absolute child — every sr-only label — lives inside it. Unpositioned,
              those children sat against the page at their own depth, made the document taller than the window, and a
              #anchor (#language after a switch, #updates) scrolled the whole frame up past the menu. */}
          <main id="main" class="relative min-w-0 flex-1 overflow-y-auto">
            <div
              class={`flex min-w-0 w-full flex-col px-4 py-5 sm:px-6 lg:px-8 lg:py-7 ${
                fill ? 'h-full' : 'min-h-full'
              }`}
            >
              <AreaNav active={active} />
              <LanguageInvite place="main" />
              {children}
            </div>
          </main>
          <MobileNav active={active} />
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: AREA_NAV_JS }} />
      <script dangerouslySetInnerHTML={{ __html: AWAKENING_JS }} />
      <script dangerouslySetInnerHTML={{ __html: THEME_SWITCH_JS }} />
      <script type="module" dangerouslySetInnerHTML={{ __html: PROGRESS_BOOT }} />
    </body>
  </html>
  </>
);

/**
 * The words the page modules write after the page loads (public/i18n.mjs), in
 * the page's language. English needs nothing: the modules carry it.
 */
const BrowserMessages: FC = () => {
  const json = browserMessagesJson(currentLocale());
  return json ? <script type="application/json" id="i18n-messages" dangerouslySetInnerHTML={{ __html: json }} /> : null;
};

/** The areas' icons, by the family's own names (icons.tsx). */
const AREA_ICON: Record<AreaKey, IconName> = {
  today: 'layout-dashboard',
  opportunities: 'briefcase',
  myCareer: 'user-round',
  interviews: 'calendar',
  progress: 'chart-column',
  manage: 'layers',
};

/**
 * The Quantum Sphinx symbol: Quantum Minimal NB3 Recovery Candidate 01, served byte-for-byte
 * (SHA-256 55c917bb…). Approved by the owner for exactly these bytes.
 */
const BrandMark: FC<{ class?: string }> = ({ class: className = 'h-8 w-8' }) => (
  <img
    src={`/static/brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg?v=${APP_VERSION}`}
    alt=""
    width="1024"
    height="1024"
    class={`qs-mark shrink-0 object-contain ${className}`}
    aria-hidden="true"
  />
);

/** The W2-A Balanced wordmark, one unmodified file per theme (the dark one carries its Quantum Black ground). */
const Wordmark: FC<{ class?: string }> = ({ class: className = 'h-5' }) => (
  <>
    <img
      src={`/static/brand/W2-A-balanced-quantum-purple-on-white.svg?v=${APP_VERSION}`}
      alt=""
      width="8212"
      height="1848"
      class={`qs-wordmark-light w-auto shrink-0 ${className}`}
      aria-hidden="true"
    />
    <img
      src={`/static/brand/W2-A-balanced-white-on-quantum-black.svg?v=${APP_VERSION}`}
      alt=""
      width="8212"
      height="1848"
      class={`qs-wordmark-dark w-auto shrink-0 ${className}`}
      aria-hidden="true"
    />
  </>
);

/** One row of the menu, or one icon on the rail: the word is its name either way. */
const NavLink: FC<{ href: string; icon: IconName; label: string; current?: 'page' | 'true' | undefined }> = ({ href, icon, label, current }) => (
  <a
    href={href}
    aria-current={current}
    aria-label={label}
    title={label}
    class={`relative flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors duration-150 md:justify-center md:px-0 lg:justify-start lg:px-3 ${
      current
        ? // Never a fill alone: the bar at the menu's edge, the plum text and the weight say "you are here" too.
          'bg-surface-selected font-semibold text-accent-strong before:absolute before:inset-y-1.5 before:-start-3 before:w-1 before:rounded-e-full before:bg-accent-strong md:before:-start-2.5 lg:before:-start-3'
        : 'font-medium text-ink-muted hover:bg-surface-overlay hover:text-ink'
    }`}
  >
    <Icon name={icon} size={18} />
    <span class="truncate md:hidden lg:block">{label}</span>
  </a>
);

const AreaLink: FC<{ area: NavArea; active?: NavKey }> = ({ area, active }) => (
  <NavLink href={area.href} icon={AREA_ICON[area.key]} label={t(area.label)} current={areaCurrent(area, active)} />
);

/** The desktop menu: the five areas, and Manage and Settings a step apart. No phone sees it: the bottom bar is theirs. */
const Sidebar: FC<{ active?: NavKey }> = ({ active }) => (
  <aside class="app-sidebar hidden h-full shrink-0 flex-col border-e border-line bg-surface-raised md:flex md:w-16 lg:w-60">
    <div class="qs-lockup mb-2 flex h-[72px] shrink-0 items-center justify-center lg:justify-start lg:px-5">
      <a href="/" class="flex items-center gap-3 rounded-md" title={t('brand.name')} translate="no" dir="ltr" aria-label={`${t('brand.name')} — ${t('brand.tagline')}`}>
        <BrandMark class="h-11 w-11" />
        <span class="hidden lg:contents"><Wordmark class="h-5" /></span>
      </a>
    </div>
    <nav aria-label={t('layout.primaryNav')} class="flex-1 overflow-y-auto px-3 pb-3 pt-1 md:px-2.5 lg:px-3">
      <div class="space-y-1">
        {PRIMARY_AREAS.map((area) => (
          <AreaLink area={area} active={active} />
        ))}
      </div>
    </nav>
    <div class="shrink-0 space-y-2 border-t border-line px-3 py-3 md:px-2.5 lg:px-3">
      <nav aria-label={t('layout.secondaryNav')} class="space-y-1">
        <NavLink
          href={MANAGE_AREA.href}
          icon={AREA_ICON.manage}
          label={t(MANAGE_AREA.label)}
          current={active === SETTINGS_LINK.key || active === HELP_LINK.key ? undefined : areaCurrent(MANAGE_AREA, active)}
        />
        <NavLink href={SETTINGS_LINK.href} icon="settings" label={t(SETTINGS_LINK.label)} current={active === SETTINGS_LINK.key ? 'page' : undefined} />
        <NavLink href={HELP_LINK.href} icon="circle-help" label={t(HELP_LINK.label)} current={active === HELP_LINK.key ? 'page' : undefined} />
      </nav>
      <LanguageMenu variant="sidebar" />
      <ThemeSwitch variant="sidebar" />
      <LanguageInvite place="sidebar" />
      <p class="px-3 text-meta leading-4 text-ink-faint md:hidden lg:block">
        {t('layout.local')}
      </p>
      <VersionLine />
    </div>
  </aside>
);

/**
 * The sections of the area a page is in. It keeps every destination of the
 * five areas one click away without a long menu, and on a phone it is one
 * scrolling line, so the page below it never does.
 */
const AreaNav: FC<{ active?: NavKey }> = ({ active }) => {
  const area = areaOf(active);
  if (!area) return null;
  const sections: NavSection[] = sectionsOf(area, { employerMode: isEmployerMode() });
  return (
    <nav
      aria-label={t('layout.areaNav', { area: t(area.label) })}
      data-ui="area-nav"
      class="-mx-4 -mt-5 mb-5 flex shrink-0 gap-1 overflow-x-auto border-b border-line px-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:-mt-7 lg:px-8"
    >
      {sections.map((s) => {
        const here = s.key === active;
        return (
          <a
            href={s.href}
            aria-current={here ? 'page' : undefined}
            class={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-3 text-label transition-colors duration-150 focus-visible:[outline-offset:-2px] ${
              here ? 'border-accent-strong font-semibold text-accent-strong' : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            {t(s.label)}
          </a>
        );
      })}
    </nav>
  );
};

/**
 * Which build this is (About & Updates): the version, a development build's
 * short commit and channel, and — from the last check and the local build —
 * whether an update is out or the build waits for something. The whole line
 * opens Settings → About & Updates; a flag is a word, never a colour alone.
 */
const VersionLine: FC = () => {
  const flag = versionFlag();
  const newer = newerRelease();
  const dev = CHANNEL === 'development';
  const short = dev && RUNNING_BUILD.commit ? RUNNING_BUILD.commit.slice(0, 7) : null;
  return (
    <p class="px-3 text-meta leading-4 md:hidden lg:block">
      <a
        href="/settings?tab=general#updates"
        class="text-ink-faint transition-colors duration-150 hover:text-ink"
      >
        <span translate="no" dir="ltr">
          {t('brand.name')} v{APP_VERSION}
          {short && ` · ${short}`}
        </span>
        {dev && <> · {t('layout.devChannel')}</>}
        {flag && (
          <>
            {' · '}
            <span class="font-medium text-link">
              <span aria-hidden="true">● </span>
              {flag === 'update' ? (newer ? t('layout.newer', { version: newer }) : t('layout.updateAvailable')) : t('layout.updateAction')}
            </span>
          </>
        )}
      </a>
    </p>
  );
};

/** The phone's top line: who this is, and the way to everything that is not one of the five areas. */
const MobileBar: FC<{ active?: NavKey }> = ({ active }) => (
  <header class="app-topbar flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface-raised ps-3 pe-1 md:hidden">
    <a href="/" class="flex min-w-0 items-center gap-2.5" dir="ltr" aria-label={`${t('brand.name')} — ${t('brand.tagline')}`} translate="no">
      <BrandMark class="h-9 w-9" />
      <Wordmark class="h-[17px]" />
    </a>
    <div class="ms-auto flex items-center gap-1">
      <ThemeSwitch variant="topbar" />
      <a
        href={MANAGE_AREA.href}
        aria-label={t(MANAGE_AREA.label)}
        title={t(MANAGE_AREA.label)}
        aria-current={areaCurrent(MANAGE_AREA, active)}
        class={`grid h-11 w-11 place-items-center rounded-md hover:bg-surface-overlay ${areaOf(active)?.key === 'manage' ? 'text-accent-strong' : 'text-ink-muted'}`}
      >
        <Icon name="settings" size={20} />
      </a>
    </div>
  </header>
);

/** The five areas at the thumb. Each takes the width its own word needs, so no language's longest one is cut. */
const MobileNav: FC<{ active?: NavKey }> = ({ active }) => (
  <nav aria-label={t('layout.primaryNav')} class="app-bottombar flex h-16 min-w-0 shrink-0 overflow-x-auto border-t border-line bg-surface-raised md:hidden">
    {PRIMARY_AREAS.map((area) => {
      const current = areaCurrent(area, active);
      return (
        <a
          href={area.href}
          aria-current={current}
          class={`flex min-w-11 flex-auto flex-col items-center justify-center gap-1 px-0.5 text-meta focus-visible:[outline-offset:-2px] ${
            current ? 'font-semibold text-accent-strong' : 'text-ink-muted hover:text-ink'
          }`}
        >
          <Icon name={AREA_ICON[area.key]} size={20} />
          <span class="whitespace-nowrap">{t(area.label)}</span>
        </a>
      );
    })}
  </nav>
);
