/*
 * Design tokens — the light theme's values, by the semantic names every page
 * styles through (`tailwind.config.js` maps them, `layout.tsx` puts them on
 * `:root`). Pure: `tokens.test.ts` holds each text colour to WCAG AA on every
 * surface it can sit on, so a value changed here is checked, not eyeballed.
 * A dark theme later is a second record of the same shape plus the same test.
 */

export type Rgb = readonly [number, number, number];

export type TokenName = 'surface' | 'surface-raised' | 'surface-overlay' | 'surface-selected' | 'line' | 'line-strong' | 'ink' | 'ink-muted' | 'ink-faint' | 'accent' | 'accent-strong' | 'accent-deep' | 'ok' | 'warn' | 'danger' | 'info' | 'violet' | 'action' | 'action-hover' | 'action-pressed' | 'on-action' | 'control' | 'link' | 'link-hover';

export const TOKENS = {
  surface: [248, 245, 241], // canvas: a warm paper ground
  'surface-raised': [255, 255, 255], // where work happens: cards, tables, controls
  'surface-overlay': [240, 235, 229], // subtle: table header, toolbars, wells, inactive regions
  'surface-selected': [237, 231, 250], // active nav item, selected option, row hover (at 50 %)
  line: [228, 221, 213], // dividers and card outlines
  'line-strong': [201, 192, 182], // control borders
  ink: [13, 20, 33],
  'ink-muted': [61, 72, 89],
  'ink-faint': [86, 97, 115], // 5.4:1 on the selected surface, its hardest ground
  // The brand: magenta and plum, read off the Renaski mark. Never used to say "it went well".
  accent: [113, 56, 212], // Quantum Purple #7138D4 (Colour System V3 action.primary / focus.ring)
  'accent-strong': [84, 37, 171], // Accent Strong #5425AB (functional semantic)
  'accent-deep': [48, 22, 92], // Deep Violet #30165C
  // Green is reserved for success and health; it is never the brand.
  ok: [4, 116, 85],
  warn: [168, 71, 10],
  danger: [180, 35, 24],
  info: [29, 78, 216],
  violet: [109, 40, 217],
  // Quantum Sphinx action roles (Colour System V3): a solid fill that carries white text.
  // Kept apart from the accent text roles because the dark theme splits them (fill purple, text cyan).
  action: [113, 56, 212], // action.primary #7138D4
  'action-hover': [84, 37, 171], // action.primary-hover #5425AB
  'action-pressed': [48, 22, 92], // action.primary-pressed #30165C
  'on-action': [255, 255, 255], // action.on-primary
  // V2 conformance (Colour System V3): the boundary an input needs to be found, and link text.
  control: [86, 97, 115], // border.control #566173 — inputs, selects, text areas (not decorative lines)
  link: [113, 56, 212], // text.link #7138D4
  'link-hover': [84, 37, 171], // text.link-hover #5425AB
} as const satisfies Record<TokenName, Rgb>;

/**
 * The dark theme (Colour System V3, themes.dark). Same names, second set of values:
 * no component is rewritten. Status tones keep their light values: on the dark ground
 * they are fills that carry white text, never text (3.04–3.52:1; the Task 3 role
 * specification prohibits status-as-text on dark). Isolated development only — the
 * historical product had no dark theme.
 */
export const DARK_TOKENS = {
  surface: [5, 5, 8], // bg.app #050508
  'surface-raised': [5, 5, 8], // bg.surface #050508 (cards are drawn by their divider outline)
  'surface-overlay': [20, 20, 23], // bg.elevated #141417
  'surface-selected': [48, 22, 92], // bg.selected #30165C
  line: [54, 54, 66], // border.divider #363642
  'line-strong': [201, 200, 239], // border.control #C9C8EF
  ink: [255, 255, 255], // text.primary
  'ink-muted': [201, 200, 239], // text.secondary #C9C8EF
  'ink-faint': [162, 161, 193], // text.muted #A2A1C1
  accent: [99, 229, 245], // focus.ring / progress.fill / text.link #63E5F5
  'accent-strong': [99, 229, 245], // text.accent #63E5F5
  'accent-deep': [255, 255, 255], // text.link-hover #FFFFFF
  ok: [4, 116, 85],
  warn: [168, 71, 10],
  danger: [180, 35, 24],
  info: [29, 78, 216],
  violet: [207, 101, 223], // text.ai #CF65DF
  action: [113, 56, 212], // action.primary #7138D4
  'action-hover': [81, 71, 217], // action.primary-hover #5147D9
  'action-pressed': [113, 56, 212], // action.primary-pressed #7138D4
  'on-action': [255, 255, 255],
  control: [201, 200, 239], // border.control #C9C8EF
  link: [99, 229, 245], // text.link #63E5F5
  'link-hover': [255, 255, 255], // text.link-hover #FFFFFF
} as const satisfies Record<TokenName, Rgb>;


/** The `:root` block: one `--name: r g b;` per token, consumed as `rgb(var(--name) / alpha)`. */
export function rootBlock(tokens: Record<string, Rgb> = TOKENS, selector = ':root'): string {
  const lines = Object.entries(tokens).map(([name, [r, g, b]]) => `    --${name}: ${r} ${g} ${b};`);
  return `${selector} {\n${lines.join('\n')}\n  }`;
}

/** The dark values, scoped to the preview switch (html[data-theme="dark"]). */
export function darkBlock(): string {
  return rootBlock(DARK_TOKENS, 'html[data-theme="dark"]');
}

/** `#RRGGBB`, for the two places CSS variables cannot reach: a data-URI and a comment. */
export function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** `fg` at `alpha` over `bg` — what a `bg-ok/10` pill really is. */
export function blend(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  const mix = (i: 0 | 1 | 2) => Math.round(alpha * fg[i] + (1 - alpha) * bg[i]);
  return [mix(0), mix(1), mix(2)];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.1 contrast ratio, 1–21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
