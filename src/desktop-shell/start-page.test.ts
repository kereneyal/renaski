import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { APPROVED_MEDIA } from '../packaging/rules';
import { holdMs, MOTION_MS, SETTLED_MS, START_SURFACE, START_SYMBOL, START_WORDMARK, startMode, startPageHtml, type StartMode } from './start-page';

const ROOT = join(__dirname, '..', '..');
const symbolSvg = readFileSync(join(ROOT, START_SYMBOL), 'utf8');
const wordmarkSvg = readFileSync(join(ROOT, START_WORDMARK), 'utf8');
const html = (mode: StartMode, firstLaunch = mode === 'motion'): string => startPageHtml({ mode, firstLaunch, symbolSvg, wordmarkSvg });

test('the motion plays on a first launch only, and never under reduced motion', () => {
  const fresh = { hasDatabase: false, alreadyShown: false, reducedMotion: false };
  assert.equal(startMode(fresh), 'motion');
  assert.equal(startMode({ ...fresh, hasDatabase: true }), 'still', 'an existing install, an update included');
  assert.equal(startMode({ ...fresh, alreadyShown: true }), 'still', 'a first start that failed after showing it');
  assert.equal(startMode({ ...fresh, reducedMotion: true }), 'still');
});

test('a ready dashboard waits only for the first-launch identity to settle, and never past that', () => {
  assert.equal(holdMs('motion', 0), SETTLED_MS);
  assert.equal(holdMs('motion', 600), SETTLED_MS - 600);
  assert.equal(holdMs('motion', SETTLED_MS), 0);
  assert.equal(holdMs('motion', 60_000), 0);
  assert.equal(holdMs('motion', -5_000), SETTLED_MS);
  assert.equal(holdMs('motion', null), 0, 'a page that never appeared holds nothing back');
  assert.equal(holdMs('still', 0), 0);
  assert.equal(MOTION_MS, 1_600);
  assert.equal(SETTLED_MS - MOTION_MS, 1_200, 'the finished identity is held still');
  const late = Number(html('motion').match(/\.motion \.status \{ animation-delay: (\d+)ms/)![1]);
  assert.ok(late > SETTLED_MS, 'no words during the hold');
});

test('the page carries the approved symbol and wordmark byte for byte', () => {
  for (const [file, svg] of [[START_SYMBOL, symbolSvg], [START_WORDMARK, wordmarkSvg]] as const) {
    assert.equal(createHash('sha256').update(svg).digest('hex'), APPROVED_MEDIA.get(file), `${file} is the approved file`);
    const carried = [...html('motion').matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1]!, 'base64').toString('utf8'));
    assert.ok(carried.includes(svg), `${file} is in the page unchanged`);
  }
});

test('the page is self-contained: no script, no media, nothing fetched', () => {
  for (const mode of ['motion', 'still'] as const) {
    assert.doesNotMatch(html(mode), /<script|<video|<audio|<canvas|\.mp4|\.webm|https?:|\/\/static/i);
    assert.match(html(mode), /default-src 'none'/);
  }
});

test('every animation belongs to the first launch, except the late status line, and reduced motion stops them all', () => {
  const css = html('motion').match(/<style>([\s\S]*)<\/style>/)![1]!;
  const moving = [...css.matchAll(/([^{}]+)\{[^{}]*\banimation:(?!\s*none)/g)].map((m) => m[1]!.trim());
  assert.ok(moving.length >= 5);
  assert.deepEqual(moving.filter((sel) => !sel.startsWith('.motion ')), ['.status']);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \.motion \* \{ animation: none !important; transition: none !important; \}/);
  assert.doesNotMatch(css, /infinite|forwards|both/, 'nothing loops, and the end state is the page’s own styles');
  assert.match(html('still'), /<body class="still">/);
});

test('the page says what is happening, and sits on Welcome’s ground', () => {
  assert.match(html('motion'), /role="status">Setting up Renaski\. The first start takes longer\.</);
  assert.match(html('still', true), /The first start takes longer\./, 'reduced motion on a first launch keeps the words');
  assert.match(html('still'), /role="status">Starting Renaski…</);
  assert.match(html('motion'), /alt="Renaski"/);
  const surface = readFileSync(join(ROOT, 'src', 'web', 'tokens.ts'), 'utf8').match(/surface: \[(\d+), (\d+), (\d+)\]/)!;
  assert.equal(START_SURFACE, `#${surface.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`);
});
