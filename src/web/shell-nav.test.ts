import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MANAGE_AREA, PRIMARY_AREAS, areaCurrent, areaOf, sectionsOf, type NavKey } from './shell-nav';

const hrefs = (employerMode: boolean): string[] =>
  [...PRIMARY_AREAS, MANAGE_AREA].flatMap((area) => sectionsOf(area, { employerMode }).map((s) => s.href));

test('the primary navigation is exactly the five areas, in order', () => {
  assert.deepEqual(PRIMARY_AREAS.map((a) => a.key), ['today', 'opportunities', 'myCareer', 'interviews', 'progress']);
  assert.deepEqual(PRIMARY_AREAS.map((a) => a.href), ['/', '/jobs', '/career', '/interviews', '/progress']);
});

test('every destination of the old menu is still one click from the shell', () => {
  const old = [
    '/follow-ups', '/digest', '/insights', '/notifications', '/jobs', '/saved-searches', '/board', '/duplicates',
    '/applications', '/interviews', '/contacts', '/approvals', '/claims', '/career', '/linkedin', '/answers',
    '/resumes', '/target', '/letter', '/targets', '/companies', '/research', '/compensation', '/discovery',
    '/sources', '/runs', '/ai', '/activity', '/screen', '/settings',
  ];
  const reachable = new Set(hrefs(true));
  assert.deepEqual(old.filter((href) => !reachable.has(href)), []);
});

test('a page sits in exactly one area', () => {
  const keys = [...PRIMARY_AREAS, MANAGE_AREA].flatMap((a) => a.sections.map((s) => s.key));
  assert.equal(new Set(keys).size, keys.length);
});

test('Career Master and the verified record stand next to each other', () => {
  const area = PRIMARY_AREAS.find((a) => a.key === 'myCareer')!;
  assert.deepEqual(area.sections.slice(0, 2).map((s) => s.key), ['career', 'claims']);
});

test('Companies is an opportunity, and Approvals is managed, never a section of Today', () => {
  assert.equal(areaOf('companies')?.key, 'opportunities');
  assert.equal(areaOf('applications')?.key, 'opportunities');
  assert.equal(areaOf('approvals')?.key, 'manage');
  assert.ok(!PRIMARY_AREAS.some((area) => area.sections.some((s) => s.key === 'approvals')));
});

test('Screening stays under Manage, and only there', () => {
  assert.equal(areaOf('screen')?.key, 'manage');
  assert.ok(sectionsOf(MANAGE_AREA, { employerMode: true }).some((s) => s.key === 'screen' && s.href === '/screen'));
  assert.ok(!sectionsOf(MANAGE_AREA, { employerMode: false }).some((s) => s.key === 'screen'));
});

test('the SpeakApp inbox is under Interviews, and its connection under Settings', () => {
  assert.equal(areaOf('speakappInbox')?.key, 'interviews');
  assert.equal(areaOf('settings')?.key, 'manage');
});

test('Screening is listed only in employer mode', () => {
  assert.ok(hrefs(true).includes('/screen'));
  assert.ok(!hrefs(false).includes('/screen'));
});

test('a page knows its area; a page with none (the wizard) has none', () => {
  assert.equal(areaOf('claims')?.key, 'myCareer');
  assert.equal(areaOf(undefined), null);
});

test('a primary link is the current page at home and "in this area" below it', () => {
  const opportunities = PRIMARY_AREAS.find((a) => a.key === 'opportunities')!;
  assert.equal(areaCurrent(opportunities, 'jobs'), 'page');
  assert.equal(areaCurrent(opportunities, 'board'), 'true');
  assert.equal(areaCurrent(opportunities, 'career'), undefined);
  assert.equal(areaCurrent(opportunities, undefined), undefined);
});

test('every `active` a page names is on the map', () => {
  const pages = join(__dirname, 'pages');
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const named = new Set<string>();
  for (const f of readdirSync(pages)) {
    if (!f.endsWith('.tsx') || f.includes('.test.')) continue;
    for (const m of readFileSync(join(pages, f), 'utf8').matchAll(/\bactive="([a-zA-Z]+)"/g)) named.add(m[1]!);
  }
  assert.deepEqual([...named].filter((key) => areaOf(key as NavKey) === null), []);
});

test('the phone has no drawer left: the old off-canvas menu is gone from the layout', () => {
  const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');
  for (const gone of ['nav-toggle', 'nav-backdrop', 'data-nav-open']) assert.ok(!layout.includes(gone), gone);
});

test('the bottom bar sizes each area by its own word, so "Opportunities" is never cut at 375px', () => {
  const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');
  const bar = /const MobileNav[\s\S]*?\n\);/.exec(layout)?.[0] ?? '';
  assert.match(bar, /flex-auto/);
  assert.doesNotMatch(bar, /truncate/);
});
