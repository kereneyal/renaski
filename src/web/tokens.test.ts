import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DARK_TOKENS, TOKENS, blend, contrast, hex, rootBlock, type Rgb, type TokenName } from './tokens';

const AA = 4.5;
/** Helper and meta text is small and everywhere: it is held a step above AA (2.40.0). */
const HELPER = 5;
/** The pill's tint over white — `pill-*` in src/web/tailwind.css paints the same share. */
const PILL_TINT = 0.12;
const WHITE: Rgb = [255, 255, 255];
const SURFACES: TokenName[] = ['surface', 'surface-raised', 'surface-overlay', 'surface-selected'];
const TONES: TokenName[] = ['ok', 'warn', 'danger', 'info', 'violet'];

const passes = (fg: Rgb, bg: Rgb, floor: number, what: string) => {
  const ratio = contrast(fg, bg);
  assert.ok(ratio >= floor, `${what}: ${ratio.toFixed(2)} < ${floor} (${hex(fg)} on ${hex(bg)})`);
};

describe('contrast arithmetic', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    assert.equal(Math.round(contrast([0, 0, 0], WHITE)), 21);
    assert.equal(contrast(TOKENS.ink, TOKENS.ink), 1);
  });

  it('blends a tint over its ground the way bg-tone/10 paints it', () => {
    assert.deepEqual(blend([0, 0, 0], WHITE, 0.1), [230, 230, 230]);
    assert.deepEqual(blend(TOKENS.ok, WHITE, 1), [...TOKENS.ok]);
  });
});

describe('text on surfaces (WCAG 2.1 AA, normal text)', () => {
  for (const ink of ['ink', 'ink-muted', 'ink-faint', 'accent-strong'] as const) {
    const floor = ink === 'accent-strong' ? AA : HELPER;
    for (const surface of SURFACES) {
      it(`${ink} on ${surface}`, () => passes(TOKENS[ink], TOKENS[surface], floor, `${ink} on ${surface}`));
    }
  }

  it('the row hover — selected at 50 % over white — still carries faint text', () => {
    passes(TOKENS['ink-faint'], blend(TOKENS['surface-selected'], WHITE, 0.5), HELPER, 'ink-faint on the row hover');
  });
});

describe('status tones', () => {
  for (const tone of TONES) {
    it(`${tone}: on white, on its 12 % pill, on its 5 % flash, on the canvas`, () => {
      passes(TOKENS[tone], WHITE, AA, `${tone} on white`);
      passes(TOKENS[tone], blend(TOKENS[tone], WHITE, PILL_TINT), AA, `${tone} on its pill`);
      passes(TOKENS[tone], blend(TOKENS[tone], WHITE, 0.05), AA, `${tone} on its flash`);
      passes(TOKENS[tone], TOKENS.surface, AA, `${tone} on the canvas`);
    });
  }

  it('a plum chip reads on every ground it is laid on', () => {
    for (const ground of ['surface', 'surface-raised'] as const) {
      passes(TOKENS['accent-strong'], blend(TOKENS.accent, TOKENS[ground], 0.1), AA, `accent-strong on accent/10 over ${ground}`);
    }
  });
});

describe('filled buttons and the focused control', () => {
  it('white text on the solid buttons', () => {
    for (const fill of ['accent-strong', 'accent-deep', 'warn', 'action', 'action-hover', 'action-pressed'] as const) passes(WHITE, TOKENS[fill], AA, `white on ${fill}`);
  });

  it('the focused control border is a 3:1 indicator against the control and the page', () => {
    passes(TOKENS['accent-strong'], WHITE, 3, 'focus border on white');
    passes(TOKENS['accent-strong'], TOKENS.surface, 3, 'focus border on the canvas');
  });
});

describe('the palette says what the brand says', () => {
  const hue = ([r, g, b]: Rgb): number => {
    const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
    const d = hi - lo;
    const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return h * 60;
  };

  it('the ground is warm and light: red over green over blue, on every base surface and line', () => {
    for (const name of ['surface', 'surface-overlay', 'line', 'line-strong'] as const) {
      const [r, g, b] = TOKENS[name];
      assert.ok(r > g && g > b, `${name} ${hex(TOKENS[name])} is not warm`);
    }
    assert.ok(contrast(TOKENS.surface, [0, 0, 0]) > 18, 'the canvas is light');
  });

  it('text is dark ink', () => {
    assert.ok(contrast(TOKENS.ink, WHITE) >= 15);
  });

  it('every brand accent is the approved Quantum Sphinx functional accent (Colour System V3)', () => {
    assert.equal(hex(TOKENS.accent), '#7138D4'); // Quantum Purple
    assert.equal(hex(TOKENS['accent-strong']), '#5425AB'); // Accent Strong (functional semantic)
    assert.equal(hex(TOKENS['accent-deep']), '#30165C'); // Deep Violet
    assert.equal(hex(TOKENS['surface-selected']), '#EDE7FA'); // Soft Lavender
    for (const name of ['accent', 'accent-strong', 'accent-deep'] as const) {
      const h = hue(TOKENS[name]);
      assert.ok(h >= 255 && h <= 275, `${name} hue ${h.toFixed(0)} is not violet`);
    }
  });

  it('green is reserved: the success tone is green, and no accent is', () => {
    const h = hue(TOKENS.ok);
    assert.ok(h >= 120 && h <= 180, `ok hue ${h.toFixed(0)}`);
    for (const name of ['accent', 'accent-strong', 'accent-deep', 'surface-selected'] as const) {
      assert.notDeepEqual(TOKENS[name], TOKENS.ok, name);
      const g = hue(TOKENS[name]);
      assert.ok(g < 90 || g > 200, `${name} reads green`);
    }
  });
});

describe('the :root block', () => {
  it('declares every token once as an RGB triplet', () => {
    const css = rootBlock();
    for (const [name, [r, g, b]] of Object.entries(TOKENS)) {
      assert.equal(css.split(`--${name}: ${r} ${g} ${b};`).length, 2, name);
    }
    assert.match(css, /^:root \{\n/);
  });

  it('writes a hex for the places a CSS variable cannot reach', () => {
    assert.equal(hex(TOKENS['ink-faint']), '#566173');
    assert.equal(hex(TOKENS.warn), '#A8470A');
    assert.equal(hex(TOKENS.danger), '#B42318');
  });
});

describe('Colour System V3 conformance (V2): control boundaries and links', () => {
  it('maps border.control, text.link and text.link-hover exactly', () => {
    assert.equal(hex(TOKENS.control), '#566173');
    assert.equal(hex(TOKENS.link), '#7138D4');
    assert.equal(hex(TOKENS['link-hover']), '#5425AB');
    assert.equal(hex(DARK_TOKENS.control), '#C9C8EF');
    assert.equal(hex(DARK_TOKENS.link), '#63E5F5');
    assert.equal(hex(DARK_TOKENS['link-hover']), '#FFFFFF');
  });
  for (const [theme, T] of [['light', TOKENS], ['dark', DARK_TOKENS]] as const) {
    for (const surface of ['surface', 'surface-raised', 'surface-overlay', 'surface-selected'] as const) {
      it(`${theme}: an input boundary is a 3:1 indicator on ${surface}`, () => passes(T.control, T[surface], 3, `${theme} control on ${surface}`));
      it(`${theme}: link and link hover text read on ${surface}`, () => {
        passes(T.link, T[surface], AA, `${theme} link on ${surface}`);
        passes(T['link-hover'], T[surface], AA, `${theme} link-hover on ${surface}`);
      });
    }
  }
});

describe('V2 refinement pairs (shared styling in tailwind.css)', () => {
  it('dark status icons and dots are 3:1 graphics on the card surface', () => {
    for (const k of ['ok', 'warn', 'danger', 'info'] as const) passes(DARK_TOKENS[k], DARK_TOKENS['surface-raised'], 3, `dark ${k} graphic on card`);
  });
  it('the dashboard hero: label text and the leading action bar', () => {
    passes(TOKENS['accent-strong'], TOKENS['surface-selected'], AA, 'light hero label');
    passes(TOKENS.ink, TOKENS['surface-selected'], AA, 'light hero text');
    passes(TOKENS['ink-muted'], TOKENS['surface-selected'], AA, 'light hero detail');
    passes(TOKENS.action, TOKENS['surface-selected'], 3, 'light hero bar');
    passes(DARK_TOKENS['accent-strong'], DARK_TOKENS['surface-overlay'], AA, 'dark hero label');
    passes(DARK_TOKENS['ink-muted'], DARK_TOKENS['surface-overlay'], AA, 'dark hero detail');
    passes(DARK_TOKENS.link, DARK_TOKENS['surface-overlay'], 3, 'dark hero bar');
  });
  it('KPI numbers in accent-strong read on cards in both themes', () => {
    passes(TOKENS['accent-strong'], TOKENS['surface-raised'], AA, 'light KPI');
    passes(DARK_TOKENS['accent-strong'], DARK_TOKENS['surface-raised'], AA, 'dark KPI');
  });
  it('dark secondary control text reads on its elevated and hover fills', () => {
    passes(DARK_TOKENS.ink, DARK_TOKENS['surface-overlay'], AA, 'dark secondary');
    passes(DARK_TOKENS.ink, DARK_TOKENS['surface-selected'], AA, 'dark secondary hover');
    passes(DARK_TOKENS['line-strong'], DARK_TOKENS['surface-overlay'], 3, 'dark secondary boundary');
  });
});

describe('dark theme (Colour System V3 themes.dark)', () => {
  const D = DARK_TOKENS;
  const DARK_SURFACES = ['surface', 'surface-raised', 'surface-overlay', 'surface-selected'] as const;

  it('declares every light token, and only those', () => {
    assert.deepEqual(Object.keys(D).sort(), Object.keys(TOKENS).sort());
  });

  it('keeps the status tones unchanged (owner decision 6: preserve semantic colours)', () => {
    for (const tone of ['ok', 'warn', 'danger', 'info'] as const) assert.deepEqual(D[tone], TOKENS[tone], tone);
  });

  for (const ink of ['ink', 'ink-muted', 'ink-faint', 'accent', 'accent-strong', 'accent-deep', 'violet'] as const) {
    for (const surface of DARK_SURFACES) {
      it(`${ink} on ${surface}`, () => passes(D[ink], D[surface], AA, `dark ${ink} on ${surface}`));
    }
  }

  it('status is a filled chip carrying white text, never text on the dark ground', () => {
    for (const tone of ['ok', 'warn', 'danger', 'info'] as const) {
      passes(WHITE, D[tone], AA, `white on ${tone} chip`);
      assert.ok(contrast(D[tone], D.surface) < AA, `${tone} as text would pass — the prohibition can be revisited`);
    }
  });

  it('white text on the action fills, and a 3:1 control border and focus ring', () => {
    for (const fill of ['action', 'action-hover', 'action-pressed'] as const) passes(D['on-action'], D[fill], AA, `on-action on ${fill}`);
    passes(D['line-strong'], D.surface, 3, 'control border on the dark ground');
    passes(D.accent, D.surface, 3, 'focus ring on the dark ground');
  });
});
