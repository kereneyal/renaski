import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Regression guards for the three findings the V1 runtime probes reported (identical on the
// baseline). The runtime evidence lives in the screenshot harness (a11y-check.cjs); these keep the
// source from sliding back.
const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');

test('jobs board: the bulk-bar divider is a drawn decorative rule, not a low-contrast text glyph', () => {
  const board = src('pages/board.tsx');
  assert.doesNotMatch(board, /<span class="text-line">\|<\/span>/);
  assert.match(board, /<span aria-hidden="true" class="h-4 w-px shrink-0 self-center bg-line-strong" \/>/);
});

test('interview debrief: the follow-up grid can shrink to a 320px viewport', () => {
  const interviews = src('pages/interviews.tsx');
  assert.match(interviews, /class="mt-4 grid min-w-0 grid-cols-1 gap-2 border-t border-line pt-4"/);
  assert.doesNotMatch(interviews, /class="mt-4 grid gap-2 border-t border-line pt-4"/);
});

test('applications board: the quick-move row wraps and grows instead of clipping (WCAG 1.4.12)', () => {
  const apps = src('pages/applications.tsx');
  assert.match(apps, /class="quick-move flex flex-wrap items-center/);
  assert.match(apps, /class="min-h-8 w-full min-w-\[8rem\] flex-1 rounded-md border border-control/);
  // Collapsed state hides the box entirely; the shown state has no height cap and no clipping.
  assert.match(apps, /body\[data-dnd\] \.quick-move \{ max-height: 0;/);
  assert.match(apps, /:focus-within \.quick-move \{ max-height: none;[^}]*overflow: visible; \}/);
  assert.doesNotMatch(apps, /\.quick-move \{ height: 0;/);
});

test('text inputs draw the V3 control boundary, not the decorative line colour', () => {
  const ui = src('ui.tsx');
  assert.match(ui, /'w-full rounded-md border border-control bg-surface-raised px-3 py-\[7px\]/);
});

test('forced colours: a filled primary button keeps a (transparent) border that forced-colours mode paints', () => {
  const ui = src('ui.tsx');
  assert.match(ui, /primary: 'border border-transparent bg-action text-on-action/);
});
