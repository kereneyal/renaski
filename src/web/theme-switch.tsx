/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { t } from '../i18n/t';
import { Icon, type IconName } from './icons';

/*
 * The theme selector (Quantum Sphinx): Light, Dark or
 * System, in the shared shell — at the foot of the desktop menu and in the phone's top bar — so
 * every page carries it. The choice lives in this browser's localStorage under the preview's own
 * key (THEME_BOOT in layout.tsx applies it before the first paint); no setting, no database.
 * Light stays the default when nothing was chosen. The control needs script, so it is drawn
 * hidden and shown by THEME_SWITCH_JS: no page shows a button that cannot work.
 */

export const THEME_KEY = 'renaski.preview.theme';
export type ThemeChoice = 'light' | 'dark' | 'system';

const CHOICES: { value: ThemeChoice; icon: IconName; label: Parameters<typeof t>[0] }[] = [
  { value: 'light', icon: 'sun', label: 'layout.theme.light' },
  { value: 'dark', icon: 'moon', label: 'layout.theme.dark' },
  { value: 'system', icon: 'monitor', label: 'layout.theme.system' },
];

const BUTTON =
  'grid place-items-center rounded text-ink-muted transition-colors duration-150 hover:bg-surface-overlay hover:text-ink ' +
  'aria-pressed:bg-surface-selected aria-pressed:text-accent-strong';

/** One segmented control: three icon buttons, each named in the page's language, the chosen one pressed. */
export const ThemeSwitch: FC<{ variant: 'sidebar' | 'topbar' }> = ({ variant }) => {
  const group = (
    <div
      role="group"
      aria-label={t('layout.theme.label')}
      data-ui="theme-switch"
      class={`inline-flex shrink-0 gap-0.5 rounded-md border border-line bg-surface-raised p-0.5 ${
        variant === 'sidebar' ? 'md:flex-col lg:flex-row' : ''
      }`}
    >
      {CHOICES.map((c) => (
        <button
          type="button"
          data-theme-choice={c.value}
          aria-pressed="false"
          aria-label={t(c.label)}
          title={t(c.label)}
          class={`${BUTTON} ${variant === 'sidebar' ? 'h-8 w-8' : 'h-9 w-9'}`}
        >
          <Icon name={c.icon} size={16} />
        </button>
      ))}
    </div>
  );
  if (variant === 'topbar') return <div hidden data-theme-switch>{group}</div>;
  return (
    // The [hidden] wrapper carries no display class: one would win over the attribute and show it unwired.
    <div hidden data-theme-switch>
      <div class="flex items-center gap-3 px-3 md:justify-center md:px-0 lg:justify-between lg:px-3">
        <span class="text-sm font-medium text-ink-muted md:hidden lg:block" aria-hidden="true">
          {t('layout.theme.label')}
        </span>
        {group}
      </div>
    </div>
  );
};

/**
 * Wires every selector on the page (the menu's and the top bar's): shows them, marks the stored
 * choice pressed, and on a press stores it and applies it at once through window.__rsTheme.
 */
export const THEME_SWITCH_JS =
  "(function(){var T=window.__rsTheme;if(!T)return;var w=document.querySelectorAll('[data-theme-switch]');" +
  "function sync(){var c=T.choice();document.querySelectorAll('[data-theme-choice]').forEach(function(b){" +
  "b.setAttribute('aria-pressed',String(b.getAttribute('data-theme-choice')===c))})}" +
  "w.forEach(function(e){e.hidden=false});sync();" +
  "document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-theme-choice]');" +
  "if(!b)return;T.set(b.getAttribute('data-theme-choice'));sync()});" +
  "window.addEventListener('storage',function(e){if(e.key==='" + THEME_KEY + "'){T.apply();sync()}})})();";
