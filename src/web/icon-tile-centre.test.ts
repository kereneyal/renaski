import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Dark theme, 640px and up: a status word gets a leading dot (::before). On an icon tile — a grid that
 * centres its one icon — that dot became a second grid row and pushed the icon 5.75–6.75px below centre
 * (Progress: the KPI cards' New / Alerted / Applied, Recent activity's fetched / matches / alerts; Saved,
 * violet, had no dot and stayed centred). The dot is for words: a graphic is aria-hidden and never takes it.
 * Layout is not unit-testable here, so the selector and the tile's attribute are held in the source;
 * qa/icon-align measured the centring in Chrome (0.00px, light and dark, en and he, desktop and phone).
 */
const css = readFileSync(join(__dirname, 'tailwind.css'), 'utf8');
const ui = readFileSync(join(__dirname, 'ui.tsx'), 'utf8');

test('every dark status-dot rule skips aria-hidden graphics', () => {
  const dots = css.match(/[^,{}\n]*\.text-(ok|warn|danger|info)[^,{}\n]*::before/g) ?? [];
  assert.equal(dots.length, 4, 'one dot rule per status tone');
  for (const sel of dots) assert.match(sel, /:not\(\[aria-hidden="true"\]\)::before$/, sel);
});

test('the icon tile is an aria-hidden graphic that centres its one icon', () => {
  const tile = /export const IconTile[\s\S]*?<span ([^>]*)>/.exec(ui);
  assert.ok(tile, 'IconTile renders a span');
  assert.match(tile[1]!, /aria-hidden="true"/);
  assert.match(tile[1]!, /grid shrink-0 place-items-center/);
});
