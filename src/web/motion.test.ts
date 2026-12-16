import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The Quantum Sphinx motion family (U7) is CSS only: Quantum Awakening on the mark, Quantum Pulse on the
 * navigation progress line, Quantum Achievement on a success flash. Under prefers-reduced-motion every one
 * of them falls back to a still state. The Quantum Ascension cinematic (MOT-001) is not part of the product
 * while its rights are open (D-036). Motion is not observable here, so the rules are held in the source and
 * in the generated stylesheet the browser actually loads.
 */
const uncomment = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const src = uncomment(readFileSync(join(__dirname, 'tailwind.css'), 'utf8'));
const built = uncomment(readFileSync(join(__dirname, 'public', 'tailwind.css'), 'utf8'));
const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');

/** Every selector of the motion family that starts an animation, from the source stylesheet. */
function animated(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}@]+)\{[^{}]*\banimation\s*:\s*(?!none)[^;{}]+[;}]/g)) {
    for (const sel of m[1]!.split(',').map((s) => s.trim())) if (/^(\.qs-|#page-progress)/.test(sel)) out.push(sel);
  }
  return out;
}

/** The selectors a prefers-reduced-motion block sets to animation: none. */
function stilled(css: string): Set<string> {
  const out = new Set<string>();
  for (const block of css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
    for (const rule of block[1]!.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/animation\s*:\s*none/.test(rule[2]!)) for (const sel of rule[1]!.split(',')) out.add(sel.trim());
    }
  }
  return out;
}

test('every motion-family animation has a reduced-motion still state (source)', () => {
  const moving = animated(src);
  assert.deepEqual([...new Set(moving)].sort(), ['#page-progress', '.qs-achievement', '.qs-awakening', '.qs-pulse']);
  const still = stilled(src);
  for (const sel of moving) assert.ok(still.has(sel), `${sel} keeps moving under prefers-reduced-motion`);
});

test('the generated stylesheet the browser loads keeps the reduced-motion still states', () => {
  const moving = animated(built);
  assert.ok(moving.length >= 4, 'the motion family is in the generated stylesheet');
  const still = stilled(built);
  for (const sel of moving) assert.ok(still.has(sel), `${sel} keeps moving under prefers-reduced-motion in public/tailwind.css`);
});

test('Quantum Awakening leaves nothing on the mark when it ends (no forwards or both fill)', () => {
  for (const css of [src, built]) {
    const rule = css.match(/\.qs-awakening\s*\{([^}]*)\}/)?.[1] ?? '';
    assert.match(rule, /animation\s*:/, 'the Awakening rule is present');
    assert.doesNotMatch(rule, /\b(forwards|both)\b/, 'a kept end frame would pin its filter over the theme rules');
  }
});

test('Quantum Awakening runs once per browser session, on the mark only', () => {
  assert.match(layout, /sessionStorage\.getItem\(k\)\)return;sessionStorage\.setItem\(k,'1'\)/);
  assert.match(layout, /querySelectorAll\('\.qs-mark'\)/);
  assert.equal(layout.match(/__html: AWAKENING_JS/g)?.length, 1, 'wired once, in the shell');
});

test('no Quantum Ascension cinematic ships with the product (D-036)', () => {
  const pub = join(__dirname, 'public');
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const files = walk(pub).map((f) => f.slice(pub.length + 1));
  assert.deepEqual(files.filter((f) => /ascension|cinematic|mot-?001/i.test(f)), []);
  assert.deepEqual(files.filter((f) => f.startsWith('brand/') && !/\.svg$/.test(f)), [], 'the brand folder holds the approved SVGs only');
  assert.doesNotMatch(layout, /<video|\.mp4|\.webm/);
});
