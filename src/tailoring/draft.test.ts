import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleDraft, backedTerms, draftCandidates, draftMarkdown, draftText, everySourceAchieved, groupCandidates, type UsableItem } from './draft';
import type { EvidenceLevel, ItemKind, ItemStatus } from '../career/model';
import type { Gap } from './model';

function item(over: Partial<UsableItem> & { id: number }): UsableItem {
  return {
    kind: 'achievement' as ItemKind,
    text: 'Built the billing service in Node.js',
    evidenceLevel: 'verified' as EvidenceLevel,
    employer: null,
    role: null,
    startDate: null,
    endDate: null,
    context: null,
    skills: [],
    status: 'confirmed' as ItemStatus,
    ...over,
  };
}

function gap(over: Partial<Gap> & { term: string }): Gap {
  return { requirement: 'must', status: 'add', primary: false, state: 'unbacked', claimIds: [], privateIds: [], ...over };
}

test('draftCandidates: only confirmed achieved-result items naming the term are offered', () => {
  const gaps = [gap({ term: 'Node.js', requirement: 'must', primary: true }), gap({ term: 'Kubernetes' })];
  const items = [
    item({ id: 1, text: 'Ran the Node.js platform team', evidenceLevel: 'verified' }),
    item({ id: 2, skills: ['Kubernetes'], evidenceLevel: 'target_kpi' }), // a target — never offered
    item({ id: 3, skills: ['Kubernetes'], evidenceLevel: 'user_confirmed', status: 'draft' }), // not reviewed — never offered
    item({ id: 4, text: 'Nothing relevant here' }), // names no gap term
  ];
  const got = draftCandidates(gaps, items);
  assert.deepEqual(
    got.map((c) => c.itemId),
    [1],
  );
  assert.equal(got[0]!.term, 'Node.js');
  assert.equal(got[0]!.primary, true);
  assert.equal(got[0]!.suggested, 'Ran the Node.js platform team');
});

test('draftCandidates: a term with several backers offers the strongest evidence first, capped', () => {
  const gaps = [gap({ term: 'Go' })];
  const items = [
    item({ id: 10, skills: ['Go'], evidenceLevel: 'user_confirmed' }),
    item({ id: 11, skills: ['Go'], evidenceLevel: 'verified' }),
  ];
  const got = draftCandidates(gaps, items);
  assert.deepEqual(
    got.map((c) => c.itemId),
    [11, 10],
  );
});

test('groupCandidates: an item naming several gaps is offered once, listing them', () => {
  const gaps = [gap({ term: 'Node.js' }), gap({ term: 'TypeScript' }), gap({ term: 'Go' })];
  const items = [item({ id: 1, skills: ['Node.js', 'TypeScript'], text: 'Platform work across the stack' }), item({ id: 2, skills: ['Go'], text: 'Shipped the services' })];
  const offers = groupCandidates(draftCandidates(gaps, items));
  assert.deepEqual(
    offers.map((o) => [o.itemId, o.terms]),
    [
      [1, ['Node.js', 'TypeScript']],
      [2, ['Go']],
    ],
  );
});

test('backedTerms: only gap terms a usable item backs', () => {
  const gaps = [gap({ term: 'Node.js' }), gap({ term: 'Rust' })];
  const items = [item({ id: 1, text: 'Shipped a Node.js service' }), item({ id: 2, skills: ['Rust'], evidenceLevel: 'gap' })];
  assert.deepEqual(backedTerms(gaps, items), ['Node.js']);
});

test('assembleDraft: the gate drops every non-usable item, even when its id is selected', () => {
  const items = [
    item({ id: 1, evidenceLevel: 'target_kpi' }),
    item({ id: 2, evidenceLevel: 'strategy_proposal' }),
    item({ id: 3, evidenceLevel: 'gap' }),
    item({ id: 4, status: 'draft' }),
    item({ id: 5, status: 'rejected' }),
  ];
  const draft = assembleDraft({
    selections: items.map((i) => ({ itemId: i.id, text: 'forged resume line' })),
    skillTerms: [],
    gapTerms: ['Node.js'],
    items,
  });
  assert.deepEqual(draft.lines, []);
  assert.deepEqual(
    draft.dropped.map((d) => [d.itemId, d.reason]),
    [
      [1, 'not_usable'],
      [2, 'not_usable'],
      [3, 'not_usable'],
      [4, 'not_usable'],
      [5, 'not_usable'],
    ],
  );
});

test('assembleDraft: a forged or unknown id is dropped as not_found', () => {
  const draft = assembleDraft({ selections: [{ itemId: 999, text: 'anything' }], skillTerms: [], gapTerms: [], items: [item({ id: 1 })] });
  assert.deepEqual(draft.lines, []);
  assert.deepEqual(draft.dropped, [{ itemId: 999, reason: 'not_found' }]);
});

test('assembleDraft: a usable item becomes a bullet keeping the edited phrasing and its source', () => {
  const items = [item({ id: 7, text: 'Original words', evidenceLevel: 'verified', skills: ['Node.js'] })];
  const draft = assembleDraft({
    selections: [{ itemId: 7, text: '  Rewrote the billing   service in Node.js  ' }],
    skillTerms: [],
    gapTerms: ['Node.js', 'TypeScript'],
    items,
  });
  assert.equal(draft.lines.length, 1);
  const line = draft.lines[0]!;
  assert.equal(line.kind, 'bullet');
  assert.equal(line.text, 'Rewrote the billing service in Node.js'); // trimmed, whitespace collapsed
  assert.deepEqual(line.terms, ['Node.js']); // the gap it answers, from the stored item not the edit
  assert.deepEqual(line.sources, [{ itemId: 7, evidenceLevel: 'verified' }]);
});

test('assembleDraft: an empty phrasing is dropped, never a blank line', () => {
  const draft = assembleDraft({ selections: [{ itemId: 1, text: '   ' }], skillTerms: [], gapTerms: ['Node.js'], items: [item({ id: 1, skills: ['Node.js'] })] });
  assert.deepEqual(draft.lines, []);
  assert.deepEqual(draft.dropped, [{ itemId: 1, reason: 'empty' }]);
});

test('assembleDraft: the skills line carries only backed gap terms, with its sources, and comes first', () => {
  const items = [item({ id: 1, skills: ['Node.js'], evidenceLevel: 'verified' }), item({ id: 2, skills: ['Kubernetes'], evidenceLevel: 'user_confirmed' })];
  const draft = assembleDraft({
    selections: [{ itemId: 2, text: 'Ran the Kubernetes clusters' }],
    skillTerms: ['Node.js', 'Kubernetes', 'Rust', 'TypeScript'], // Rust/TypeScript unbacked → dropped from the line
    gapTerms: ['Node.js', 'Kubernetes', 'Rust'], // TypeScript not even a gap
    items,
  });
  assert.equal(draft.lines[0]!.kind, 'skills');
  assert.deepEqual(draft.lines[0]!.terms, ['Node.js', 'Kubernetes']);
  assert.deepEqual(draft.lines[0]!.sources, [
    { itemId: 1, evidenceLevel: 'verified' },
    { itemId: 2, evidenceLevel: 'user_confirmed' },
  ]);
  assert.equal(draft.lines[1]!.kind, 'bullet');
});

test('assembleDraft: one item selected twice makes one bullet', () => {
  const items = [item({ id: 1, skills: ['Node.js'] })];
  const draft = assembleDraft({
    selections: [
      { itemId: 1, text: 'First' },
      { itemId: 1, text: 'Second' },
    ],
    skillTerms: [],
    gapTerms: ['Node.js'],
    items,
  });
  assert.equal(draft.lines.filter((l) => l.kind === 'bullet').length, 1);
  assert.equal(draft.lines[0]!.text, 'First');
});

test('everySourceAchieved: always true for an assembled draft (the gate guarantees it)', () => {
  const items = [item({ id: 1, skills: ['Node.js'], evidenceLevel: 'verified' })];
  const draft = assembleDraft({ selections: [{ itemId: 1, text: 'Shipped it' }], skillTerms: ['Node.js'], gapTerms: ['Node.js'], items });
  assert.equal(everySourceAchieved(draft), true);
});

test('draftText / draftMarkdown: lines render with a copyable body and source notes carrying evidence levels', () => {
  const items = [item({ id: 3, skills: ['Node.js'], evidenceLevel: 'verified' }), item({ id: 5, text: 'Cut p95 latency 40%', evidenceLevel: 'user_confirmed', skills: ['Node.js'] })];
  const draft = assembleDraft({ selections: [{ itemId: 5, text: 'Cut p95 latency 40%' }], skillTerms: ['Node.js'], gapTerms: ['Node.js'], items });
  assert.equal(draftText(draft), 'Node.js\n• Cut p95 latency 40%');
  const md = draftMarkdown(draft, { title: 'Backend Engineer', company: 'Acme' });
  assert.match(md, /# Tailoring draft — Backend Engineer at Acme/);
  assert.match(md, /Not a resume/);
  assert.match(md, /## Skills\nNode\.js\n<!-- sources: #3 \(verified\) -->/);
  assert.match(md, /## Experience\n- Cut p95 latency 40%\n {2}<!-- answers: Node\.js · source: #5 \(user_confirmed\) -->/);
});
