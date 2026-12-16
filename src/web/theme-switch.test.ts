import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { THEME_BOOT } from './layout';
import { THEME_KEY, THEME_SWITCH_JS } from './theme-switch';

/*
 * The theme selector. The boot script and the selector's
 * wiring are run against a stand-in for the browser: the stored choice, ?theme=, the OS
 * preference and its live change, and the pressed state of every button on the page.
 */

type Btn = { choice: string; attrs: Record<string, string>; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void; closest(): Btn };

function browser({ stored, query = '', osDark = false }: { stored?: string; query?: string; osDark?: boolean }) {
  const store = new Map<string, string>(stored ? [[THEME_KEY, stored]] : []);
  const htmlAttrs = new Map<string, string>();
  const mqListeners: (() => void)[] = [];
  const docListeners: Record<string, ((e: unknown) => void)[]> = {};
  const winListeners: Record<string, ((e: unknown) => void)[]> = {};
  const mq = { matches: osDark, addEventListener: (_: string, f: () => void) => mqListeners.push(f) };
  const buttons: Btn[] = ['light', 'dark', 'system', 'light', 'dark', 'system'].map((choice) => {
    const b: Btn = {
      choice,
      attrs: { 'data-theme-choice': choice, 'aria-pressed': 'false' },
      getAttribute: (n) => b.attrs[n] ?? null,
      setAttribute: (n, v) => { b.attrs[n] = v; },
      closest: () => b,
    };
    return b;
  });
  const wrappers = [{ hidden: true }, { hidden: true }];
  const window: Record<string, unknown> = {
    matchMedia: () => mq,
    addEventListener: (t: string, f: (e: unknown) => void) => (winListeners[t] ||= []).push(f),
  };
  const ctx = {
    window,
    matchMedia: () => mq,
    location: { search: query },
    URLSearchParams,
    String,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    document: {
      documentElement: {
        setAttribute: (n: string, v: string) => void htmlAttrs.set(n, v),
        removeAttribute: (n: string) => void htmlAttrs.delete(n),
      },
      querySelectorAll: (sel: string) => (sel === '[data-theme-switch]' ? wrappers : buttons),
      addEventListener: (t: string, f: (e: unknown) => void) => (docListeners[t] ||= []).push(f),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(THEME_BOOT, ctx);
  vm.runInContext(THEME_SWITCH_JS, ctx);
  return {
    theme: () => htmlAttrs.get('data-theme') ?? null,
    stored: () => store.get(THEME_KEY) ?? null,
    pressed: () => [...new Set(buttons.filter((b) => b.attrs['aria-pressed'] === 'true').map((b) => b.choice))],
    pressedCount: () => buttons.filter((b) => b.attrs['aria-pressed'] === 'true').length,
    shown: () => wrappers.every((w) => !w.hidden),
    click: (choice: string) => docListeners.click!.forEach((f) => f({ target: buttons.find((b) => b.choice === choice) })),
    osChange: (dark: boolean) => { mq.matches = dark; mqListeners.forEach((f) => f()); },
  };
}

test('nothing stored: light, the default — no data-theme, Light pressed, the selector shown', () => {
  const b = browser({});
  assert.equal(b.theme(), null);
  assert.deepEqual(b.pressed(), ['light']);
  assert.equal(b.pressedCount(), 2, 'the menu and the top bar agree');
  assert.ok(b.shown());
});

test('nothing stored stays light even when the OS is dark (the default does not move)', () => {
  assert.equal(browser({ osDark: true }).theme(), null);
});

test('a press stores the choice and applies it at once, in every selector on the page', () => {
  const b = browser({});
  b.click('dark');
  assert.equal(b.theme(), 'dark');
  assert.equal(b.stored(), 'dark');
  assert.deepEqual(b.pressed(), ['dark']);
  b.click('light');
  assert.equal(b.theme(), 'light');
  assert.deepEqual(b.pressed(), ['light']);
});

test('the stored choice is applied on the next page before the first paint', () => {
  assert.equal(browser({ stored: 'dark' }).theme(), 'dark');
  assert.deepEqual(browser({ stored: 'dark' }).pressed(), ['dark']);
  assert.equal(browser({ stored: 'light' }).theme(), 'light');
});

test('System follows the OS, and follows it live', () => {
  const b = browser({ stored: 'system', osDark: true });
  assert.equal(b.theme(), 'dark');
  assert.deepEqual(b.pressed(), ['system']);
  b.osChange(false);
  assert.equal(b.theme(), 'light');
  b.osChange(true);
  assert.equal(b.theme(), 'dark');
});

test('a fixed choice ignores the OS changing', () => {
  const b = browser({ stored: 'light', osDark: false });
  b.osChange(true);
  assert.equal(b.theme(), 'light');
});

test('?theme= still works and is remembered; an unknown value changes nothing', () => {
  const q = browser({ query: '?theme=dark' });
  assert.equal(q.theme(), 'dark');
  assert.equal(q.stored(), 'dark');
  const s = browser({ stored: 'dark', query: '?theme=system', osDark: false });
  assert.equal(s.stored(), 'system');
  assert.equal(s.theme(), 'light');
  const x = browser({ stored: 'dark', query: '?theme=purple' });
  assert.equal(x.stored(), 'dark');
  assert.equal(x.theme(), 'dark');
});

test('the shell carries the selector in the desktop menu and the phone top bar, wired after the page', () => {
  const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');
  assert.match(layout, /<ThemeSwitch variant="sidebar" \/>/);
  assert.match(layout, /<ThemeSwitch variant="topbar" \/>/);
  assert.match(layout, /__html: THEME_SWITCH_JS/);
  assert.ok(layout.indexOf('__html: THEME_BOOT') < layout.indexOf('/static/tailwind.css'), 'the theme is set before the stylesheet');
});

test('every button is a named toggle with a sun, moon or monitor icon, in English and Hebrew', () => {
  const src = readFileSync(join(__dirname, 'theme-switch.tsx'), 'utf8');
  assert.match(src, /role="group"/);
  assert.match(src, /type="button"/);
  assert.match(src, /aria-pressed=/);
  assert.match(src, /aria-label=\{t\(c\.label\)\}/);
  for (const icon of ['sun', 'moon', 'monitor']) assert.match(src, new RegExp(`icon: '${icon}'`));
  const en = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', 'catalog', 'en.json'), 'utf8'));
  const he = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', 'catalog', 'he.json'), 'utf8'));
  for (const k of ['label', 'light', 'dark', 'system']) {
    assert.ok(en[`layout.theme.${k}`], `en layout.theme.${k}`);
    assert.ok(he[`layout.theme.${k}`] && /[֐-׿]/.test(he[`layout.theme.${k}`]), `he layout.theme.${k} is Hebrew`);
  }
});
