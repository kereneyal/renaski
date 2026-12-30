import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAchievedResult,
  usableAsResumeFact,
  itemFromForm,
  itemDraft,
  draftItemsFromText,
  careerLines,
  compareItems,
  itemNames,
  filterCareerItems,
  emptyCareerFilter,
  careerFilterActive,
} from './model';

test('isAchievedResult: only verified and user_confirmed count as achieved', () => {
  assert.equal(isAchievedResult('verified'), true);
  assert.equal(isAchievedResult('user_confirmed'), true);
  assert.equal(isAchievedResult('target_kpi'), false);
  assert.equal(isAchievedResult('strategy_proposal'), false);
  assert.equal(isAchievedResult('gap'), false);
});

test('usableAsResumeFact: a target or proposal is never usable even once confirmed', () => {
  assert.equal(usableAsResumeFact({ status: 'confirmed', evidenceLevel: 'target_kpi' }), false);
  assert.equal(usableAsResumeFact({ status: 'confirmed', evidenceLevel: 'strategy_proposal' }), false);
  assert.equal(usableAsResumeFact({ status: 'confirmed', evidenceLevel: 'gap' }), false);
  // A verified/user_confirmed item still needs the person's review.
  assert.equal(usableAsResumeFact({ status: 'draft', evidenceLevel: 'verified' }), false);
  assert.equal(usableAsResumeFact({ status: 'rejected', evidenceLevel: 'verified' }), false);
  assert.equal(usableAsResumeFact({ status: 'confirmed', evidenceLevel: 'verified' }), true);
  assert.equal(usableAsResumeFact({ status: 'confirmed', evidenceLevel: 'user_confirmed' }), true);
});

test('itemFromForm: parses a well-formed manual entry, skills as a comma list', () => {
  const r = itemFromForm({ kind: 'achievement', text: 'Led Ledgerly to $3.5M in savings', evidenceLevel: 'verified', employer: 'Harbor Systems', skills: 'payments, ledger' });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(r.fields.skills, ['payments', 'ledger']);
    assert.equal(r.fields.employer, 'Harbor Systems');
  }
});

test('itemFromForm: an empty text refuses naming the field', () => {
  const r = itemFromForm({ kind: 'achievement', text: '', evidenceLevel: 'verified' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.field, 'text');
});

test('itemFromForm: an unknown evidence level refuses', () => {
  const r = itemFromForm({ kind: 'achievement', text: 'Something', evidenceLevel: 'achieved-for-sure' });
  assert.equal(r.ok, false);
});

test('itemDraft: falls back to safe defaults for a bad draft, for redrawing the form', () => {
  const d = itemDraft({ kind: 'nope', text: 'x', evidenceLevel: 'nope' });
  assert.equal(d.kind, 'other');
  assert.equal(d.evidenceLevel, 'gap');
});

// --- Freeform text (no Career Master sections): a conservative line read. ---

test('draftItemsFromText: freeform text reads a role header with dates as a role, never pre-marked achieved', () => {
  const src = 'ExampleCo | Director of Product Management\nMay 2026-Present - Israel\nVerified\n';
  const items = draftItemsFromText(src);
  const role = items.find((i) => i.kind === 'role');
  assert.ok(role, 'expected a role item');
  assert.equal(role!.employer, 'ExampleCo');
  assert.equal(role!.role, 'Director of Product Management');
  // A stray "Verified" line never promotes a freeform item.
  assert.equal(role!.evidenceLevel, 'gap');
});

test('draftItemsFromText: freeform never infers a level from a nearby word — always gap', () => {
  // The old extractor scanned a ±2-line window and promoted this to target_kpi.
  // Per the import-quality fix, freeform text infers nothing: gap, the least trusted.
  const src = 'Proposed KPIs for the pilot\n- 10% conversion improvement over six months\n';
  const items = draftItemsFromText(src);
  const hit = items.find((i) => i.text.includes('10% conversion'));
  assert.ok(hit);
  assert.equal(hit!.evidenceLevel, 'gap');
  assert.equal(isAchievedResult(hit!.evidenceLevel), false);
});

test('draftItemsFromText: a short line with no dollar figure and no date is skipped as noise', () => {
  const src = 'Hi\nok\n';
  assert.deepEqual(draftItemsFromText(src), []);
});

test('draftItemsFromText: a freeform bullet with a dollar metric is captured even if short', () => {
  const src = '- Saved $3.5M\n';
  const items = draftItemsFromText(src);
  assert.equal(items.length, 1);
  assert.ok(items[0]!.metrics.length > 0);
});

// --- Structured Career Master: section/block/table-aware extraction (ADR 1039). ---
// Mirrors the real document's idioms: a metadata header block, instruction
// sections, `##`-delimited role/achievement blocks each ending in an explicit
// evidence marker, and pipe tables with a label header row.
const CAREER_MASTER = `## JANE EXAMPLE
# Career Master
Document field | Value
Version | 1.9
Date | 25 October 2026
Primary use | Source material for resumes

## SECTION 1
How to Use This Career Master
Operating principles
- Treat every entry as verified unless labelled otherwise
- Primary use is tailoring resumes

## SECTION 4
## Detailed Role Records
## ExampleCo | Director of Product Management
May 2026-Present - Remote, Israel
Scope Led product for a trading platform
Outcomes and proof Grew activation by 20%
Verified | Latest resume; metrics confirmed

## SECTION 5
## Achievement Evidence Bank
## A01 | Ledgerly cost and acceptance impact
Company Harbor Systems
Result Saved $3.5M across three regions
Verified | Evidence strength: High
## A02 | Cross-border platform leadership
Company Northwind Retail
Result Scaled to 120 markets
Gap | Pending metric confirmation

## SECTION 6
## Products and Initiatives Catalog
Product or initiative | Company | Purpose | Evidence or outcome
Ledgerly | Harbor Systems | Cost control | Saved $3.5M
Ledger systems | ExamplePay | Double-entry | Reconciliation automation

## SECTION 7
## Capability Map with Proof Points
Capability | Proof | Where demonstrated
Payments and financial operations | Ran settlement | Harbor Systems

## SECTION 9
## Education, Certifications and Languages
Program or degree | Institution | Year
Executive MBA | Example University | 2012
## Languages
Hebrew — Native
English — Full professional proficiency

## SECTION 11
Rules for Generating a Tailored Resume
- Never invent a metric
- Only verified claims may be used
`;

test('draftItemsFromText: a Career Master yields only semantic career units, no headers/metadata/instructions', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  const texts = items.map((i) => i.text.toLowerCase());
  for (const junk of ['version', 'document field', 'date', 'primary use', 'how to use', 'operating principles', 'rules for generating', 'treat every entry', 'never invent', 'only verified claims', 'section']) {
    assert.ok(!texts.some((t) => t.startsWith(junk)), `must not extract junk starting "${junk}"`);
  }
  // A manageable, semantic set: 1 role + 2 achievements + 2 projects + 1 expertise + 3 education/language.
  assert.equal(items.length, 9);
});

test('draftItemsFromText: a role block reads employer/role/dates and its own Verified marker', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  const roles = items.filter((i) => i.kind === 'role');
  assert.equal(roles.length, 1);
  assert.equal(roles[0]!.employer, 'ExampleCo');
  assert.equal(roles[0]!.role, 'Director of Product Management');
  assert.equal(roles[0]!.evidenceLevel, 'verified');
  assert.ok(roles[0]!.startDate && /2026/.test(roles[0]!.startDate));
});

test('draftItemsFromText: evidence level comes from the block marker, not a stray word elsewhere', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  const a01 = items.find((i) => i.text.startsWith('Ledgerly cost'));
  const a02 = items.find((i) => i.text.startsWith('Cross-border platform'));
  assert.ok(a01 && a02);
  // A01's own block says "Verified | Evidence strength: High".
  assert.equal(a01!.evidenceLevel, 'verified');
  // A02's own block says "Gap | ..." — never promoted by SECTION 1's "verified" prose.
  assert.equal(a02!.evidenceLevel, 'gap');
  assert.equal(isAchievedResult(a02!.evidenceLevel), false);
});

test('draftItemsFromText: a table yields one item per data row, never the label header row', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  const projects = items.filter((i) => i.kind === 'project').map((i) => i.text);
  assert.deepEqual(projects.sort(), ['Ledger systems', 'Ledgerly']);
  assert.ok(!items.some((i) => /product or initiative|capability|program or degree/i.test(i.text)));
  const expertise = items.filter((i) => i.kind === 'expertise');
  assert.equal(expertise.length, 1);
  assert.equal(expertise[0]!.text, 'Payments and financial operations');
});

test('draftItemsFromText: education rows and language lines are captured with their institution', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  const edu = items.filter((i) => i.kind === 'context');
  const degree = edu.find((i) => i.text.startsWith('Executive MBA'));
  assert.ok(degree);
  assert.equal(degree!.employer, 'Example University');
  assert.ok(edu.some((i) => i.text.startsWith('Hebrew')));
});

test('draftItemsFromText: no item is pre-marked reviewed, and duplicates collapse', () => {
  const items = draftItemsFromText(CAREER_MASTER);
  // Extraction never confirms: no `status` field is set here; usability needs the person.
  for (const i of items) assert.ok(!('status' in i), 'extraction must not set a review status');
  // The same role block twice collapses to one item.
  const doubled = draftItemsFromText(`## SECTION 4\n## Detailed Role Records\n${'## Acme | Engineer\n2020-2021 - Remote\nOutcomes and proof Shipped\nVerified | ok\n'.repeat(2)}`);
  assert.equal(doubled.filter((i) => i.kind === 'role').length, 1);
});

test('draftItemsFromText: two different non-Latin items are both kept; the same one twice collapses (#213)', () => {
  const block = (header: string) => `## ${header}\n2020-2021 - Remote\nOutcomes and proof Shipped\nVerified | ok\n`;
  const src = (...headers: string[]) => `## SECTION 4\n## Detailed Role Records\n${headers.map(block).join('')}`;
  const roles = (text: string) => draftItemsFromText(text).filter((i) => i.kind === 'role');
  assert.equal(roles(src('אקמה | מנהלת צוות של 12', 'ביתא | מנהלת תקציב של 12')).length, 2);
  assert.equal(roles(src('Ακμή | Μηχανικός', 'Βήτα | Μηχανικός')).length, 2);
  assert.equal(roles(src('אקמה | מנהלת צוות', 'אקמה | מנהלת צוות')).length, 1);
  // The same text in two Unicode forms is one fact.
  assert.equal(roles(src('Café | Chef', 'Cafe\u0301 | Chef')).length, 1);
});

test('itemNames: matches a skill verbatim and a whole word inside the text', () => {
  assert.equal(itemNames({ skills: ['Ledger'], text: 'x' }, 'ledger'), true);
  assert.equal(itemNames({ skills: [], text: 'Direct ledger systems experience' }, 'ledger'), true);
  assert.equal(itemNames({ skills: [], text: 'a settlement story' }, 'ledger'), false);
});

test('careerLines: only a confirmed, achieved-result item backs a term; a target never does, however well it matches', () => {
  const items = [
    { id: 1, kind: 'achievement' as const, text: 'Direct ledger systems experience at ExamplePay', evidenceLevel: 'user_confirmed' as const, status: 'confirmed' as const, employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['ledger'] },
    { id: 2, kind: 'achievement' as const, text: '10% conversion improvement target for ledger rollout', evidenceLevel: 'target_kpi' as const, status: 'confirmed' as const, employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['ledger'] },
    { id: 3, kind: 'achievement' as const, text: 'Settlement architecture work, not yet reviewed', evidenceLevel: 'verified' as const, status: 'draft' as const, employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['settlement'] },
  ];
  const lines = careerLines(['ledger', 'settlement', 'kubernetes'], items);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.itemId, 1);
  assert.equal(lines[0]!.evidenceLevel, 'user_confirmed');
});

test('filterCareerItems: status, kind and a free-text match narrow the list; empty keeps all', () => {
  const items = [
    { status: 'draft' as const, kind: 'role' as const, text: 'Director at ExampleCo', employer: 'ExampleCo', role: 'Director', context: null, skills: ['product'] },
    { status: 'confirmed' as const, kind: 'achievement' as const, text: 'Saved $3.5M at Ledgerly', employer: 'Harbor Systems', role: null, context: 'ledger work', skills: ['ledger'] },
    { status: 'draft' as const, kind: 'project' as const, text: 'Settlement architecture', employer: null, role: null, context: null, skills: [] },
  ];
  assert.equal(filterCareerItems(items, emptyCareerFilter()).length, 3);
  assert.equal(filterCareerItems(items, { status: 'draft', kind: 'all', q: '' }).length, 2);
  assert.equal(filterCareerItems(items, { status: 'all', kind: 'role', q: '' }).length, 1);
  // q matches across text, employer, role, context and skills.
  assert.equal(filterCareerItems(items, { status: 'all', kind: 'all', q: 'ledger' }).length, 1);
  assert.equal(filterCareerItems(items, { status: 'all', kind: 'all', q: 'exampleco' }).length, 1);
  assert.equal(filterCareerItems(items, { status: 'all', kind: 'all', q: 'nothing-here' }).length, 0);
});

test('careerFilterActive: true only when some part narrows', () => {
  assert.equal(careerFilterActive(emptyCareerFilter()), false);
  assert.equal(careerFilterActive({ status: 'draft', kind: 'all', q: '' }), true);
  assert.equal(careerFilterActive({ status: 'all', kind: 'all', q: '  ' }), false);
  assert.equal(careerFilterActive({ status: 'all', kind: 'all', q: 'ledger' }), true);
});

test('compareItems: a draft item sorts before a reviewed one', () => {
  const draft = { status: 'draft' as const, kind: 'achievement' as const, evidenceLevel: 'gap' as const };
  const confirmed = { status: 'confirmed' as const, kind: 'achievement' as const, evidenceLevel: 'verified' as const };
  assert.ok(compareItems(draft, confirmed) < 0);
  assert.ok(compareItems(confirmed, draft) > 0);
});
