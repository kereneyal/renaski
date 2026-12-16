import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addStage,
  allStages,
  boardStages,
  DEFAULT_WORK_STAGES,
  dotClassFor,
  isFixedStage,
  isPrepStage,
  labelFor,
  MAX_WORK_STAGES,
  moveStage,
  nextStageKey,
  parseStageConfig,
  removeStage,
  renameStage,
  slugifyLabel,
  stageMoveEffect,
  strandedStages,
  TERMINAL_KEYS,
  UNFILED_STAGE,
} from './stage-config';
import { offeredLocales, withLocale } from '../i18n/locale';
import { t } from '../i18n/t';

const W = (...keys: string[]) => keys.map((k) => ({ key: k, label: k.toUpperCase() }));

test('the Board columns hint names the fixed columns as the board names them, in every language (#572)', () => {
  for (const locale of offeredLocales()) {
    withLocale(locale, () => {
      const hint = t('settings.appliedAndTheTwoClosed');
      for (const stage of allStages([]).filter((s) => s.key === 'applied' || TERMINAL_KEYS.includes(s.key))) {
        assert.ok(hint.includes(stage.label), `${locale}: "${hint}" names ${stage.label}`);
      }
    });
  }
});

test('parse falls back to defaults on null, garbage and empty lists', () => {
  assert.deepEqual(parseStageConfig(null), DEFAULT_WORK_STAGES);
  assert.deepEqual(parseStageConfig('nope'), DEFAULT_WORK_STAGES);
  assert.deepEqual(parseStageConfig([]), DEFAULT_WORK_STAGES);
  assert.deepEqual(parseStageConfig([{ key: 'BAD KEY', label: 'x' }]), DEFAULT_WORK_STAGES);
});

test('parse drops reserved and duplicate keys', () => {
  const stored = [
    { key: 'screen', label: 'Screen' },
    { key: 'applied', label: 'Smuggled' },
    { key: 'screen', label: 'Again' },
    { key: 'offer', label: 'Offer' },
  ];
  assert.deepEqual(parseStageConfig(stored), [
    { key: 'screen', label: 'Screen' },
    { key: 'offer', label: 'Offer' },
  ]);
});

test('parse keeps a valid custom list as-is', () => {
  const stored = [{ key: 'hr-call', label: 'HR Call' }];
  assert.deepEqual(parseStageConfig(stored), stored);
});

test('slugify strips to ascii kebab', () => {
  assert.equal(slugifyLabel('HR Call!'), 'hr-call');
  assert.equal(slugifyLabel('  Take-Home  '), 'take-home');
  assert.equal(slugifyLabel('Співбесіда'), '');
});

test('addStage appends with a unique slug key', () => {
  const next = addStage(W('screen'), 'HR Call');
  assert.deepEqual(next, [...W('screen'), { key: 'hr-call', label: 'HR Call' }]);
});

test('addStage suffixes a taken key and falls back for non-ascii labels', () => {
  const withScreen = addStage(W('screen'), 'Screen!!') as { key: string }[];
  assert.equal(withScreen[withScreen.length - 1]!.key, 'screen-2');
  const cyrillic = addStage([], 'Співбесіда') as { key: string; label: string }[];
  assert.deepEqual(cyrillic, [{ key: 'stage', label: 'Співбесіда' }]);
});

test('addStage never mints a reserved key', () => {
  const next = addStage([], 'Applied') as { key: string }[];
  assert.equal(next[0]!.key, 'applied-2');
});

test('addStage guards empty, duplicate and the cap', () => {
  assert.equal(addStage([], '   '), 'empty-label');
  assert.equal(addStage(W('screen'), 'SCREEN'), 'duplicate-label');
  const full = Array.from({ length: MAX_WORK_STAGES }, (_, i) => ({
    key: `s${i}`,
    label: `S${i}`,
  }));
  assert.equal(addStage(full, 'One more'), 'limit');
});

test('removeStage drops the key or reports it unknown', () => {
  assert.deepEqual(removeStage(W('a', 'b'), 'a'), W('b'));
  assert.equal(removeStage(W('a'), 'zzz'), 'unknown-key');
});

test('the last work column cannot be removed', () => {
  assert.equal(removeStage(W('a'), 'a'), 'last-column');
});

test('a 40-char label still mints a schema-legal key on collision', () => {
  const label = 'x'.repeat(40);
  const first = addStage([], label) as { key: string }[];
  const second = addStage(
    [{ key: first[0]!.key, label: 'other name' }],
    label,
  ) as { key: string }[];
  assert.equal(first[0]!.key.length <= 40, true);
  assert.equal(second[1]!.key, `${'x'.repeat(36)}-2`);
  assert.equal(second[1]!.key.length <= 40, true);
});

test('moveStage swaps neighbours and no-ops at the edges', () => {
  assert.deepEqual(moveStage(W('a', 'b', 'c'), 'c', 'up'), W('a', 'c', 'b'));
  assert.deepEqual(moveStage(W('a', 'b'), 'a', 'up'), W('a', 'b'));
  assert.deepEqual(moveStage(W('a', 'b'), 'b', 'down'), W('a', 'b'));
  assert.deepEqual(moveStage(W('a', 'b'), 'zzz', 'down'), W('a', 'b'));
});

test('renameStage changes the label and never the key', () => {
  const next = renameStage(W('screen'), 'screen', 'First chat');
  assert.deepEqual(next, [{ key: 'screen', label: 'First chat' }]);
  assert.equal(renameStage(W('screen'), 'zzz', 'x'), 'unknown-key');
  assert.equal(renameStage(W('a', 'b'), 'a', 'B'), 'duplicate-label');
  assert.equal(renameStage(W('a'), 'a', '  '), 'empty-label');
});

test('board and full orders wrap the work list with the fixed stages', () => {
  const work = W('screen');
  assert.deepEqual(
    boardStages(work).map((s) => s.key),
    ['reviewing', 'shortlisted', 'networking', 'preparing', 'ready', 'applied', 'screen'],
  );
  assert.deepEqual(
    allStages(work).map((s) => s.key),
    ['reviewing', 'shortlisted', 'networking', 'preparing', 'ready', 'applied', 'screen', 'rejected', 'withdrawn', 'ghosted'],
  );
});

test('labelFor resolves fixed, work and unknown keys', () => {
  assert.equal(labelFor(W('screen'), 'applied'), 'Applied');
  assert.equal(labelFor(W('screen'), 'screen'), 'SCREEN');
  assert.equal(labelFor(W('screen'), 'long-gone'), 'long-gone');
});

test('nextStageKey walks the funnel forward and revives terminals', () => {
  const work = DEFAULT_WORK_STAGES;
  assert.equal(nextStageKey(work, 'applied'), 'screen');
  assert.equal(nextStageKey(work, 'screen'), 'interviewing');
  assert.equal(nextStageKey(work, 'shortlisted'), 'networking');
  assert.equal(nextStageKey(work, 'ready'), 'applied');
  assert.equal(nextStageKey(work, 'offer'), 'rejected');
  assert.equal(nextStageKey(work, 'rejected'), 'screen');
  assert.equal(nextStageKey(work, 'ghosted'), 'screen');
  assert.equal(nextStageKey([], 'applied'), 'rejected');
});

test('default dots: Applied, the work columns in cycle order, the exits, the steps before', () => {
  const work = DEFAULT_WORK_STAGES;
  assert.equal(dotClassFor(work, 'applied'), 'bg-info');
  // Not violet: that is AI spend and the Saved status only (DESIGN.md).
  assert.equal(dotClassFor(work, 'screen'), 'border-2 border-info bg-transparent');
  assert.equal(dotClassFor(work, 'interviewing'), 'bg-warn');
  assert.equal(dotClassFor(work, 'assignment'), 'border-2 border-warn bg-transparent');
  assert.equal(dotClassFor(work, 'references'), 'bg-ok');
  assert.equal(dotClassFor(work, 'offer'), 'bg-danger');
  assert.equal(dotClassFor(work, 'withdrawn'), 'bg-line-strong');
  assert.equal(dotClassFor(work, 'shortlisted'), 'border-2 border-ink-faint bg-transparent');
  assert.equal(dotClassFor(work, 'rejected'), 'bg-line-strong');
  assert.equal(dotClassFor(work, 'unknown'), 'bg-info');
});

test('a stage no column covers is stranded, and Unfiled is where it shows', () => {
  const work = [
    { key: 'screen', label: 'Screen' },
    { key: 'tech', label: 'Tech' },
  ];
  // Everything a live board holds is covered; the normal case is empty.
  assert.deepEqual(strandedStages(work, ['applied', 'screen', 'rejected', null]), []);
  // "onsite" was a column until someone removed it.
  assert.deepEqual(strandedStages(work, ['screen', 'onsite', 'onsite', 'offer']), ['onsite', 'offer']);
  // A card in Unfiled moves on into the first real column.
  assert.equal(nextStageKey(work, UNFILED_STAGE.key), 'screen');
  assert.equal(dotClassFor(work, UNFILED_STAGE.key), 'bg-info');
});

test('nobody can create a second Unfiled column', () => {
  const stored = [
    { key: 'unfiled', label: 'Mine' },
    { key: 'screen', label: 'Screen' },
  ];
  assert.deepEqual(parseStageConfig(stored), [{ key: 'screen', label: 'Screen' }]);
});

test('the §7.10 steps before applying and Withdrawn are fixed and reserved (ADR 1009)', () => {
  for (const key of ['reviewing', 'shortlisted', 'networking', 'preparing', 'ready', 'applied', 'withdrawn', 'ghosted']) {
    assert.equal(isFixedStage(key), true, key);
  }
  assert.equal(isFixedStage('screen'), false);
  assert.equal(isPrepStage('ready'), true);
  assert.equal(isPrepStage('applied'), false);
  assert.equal(isPrepStage(null), false);
  assert.deepEqual(parseStageConfig([{ key: 'shortlisted', label: 'Mine' }, { key: 'withdrawn', label: 'Mine too' }]), DEFAULT_WORK_STAGES);
  const added = addStage(W('screen'), 'Shortlisted');
  assert.ok(Array.isArray(added));
  assert.equal(added.at(-1)?.key, 'shortlisted-2', 'a work column never takes a fixed key');
});

test('a move past the steps before applying marks the job applied, and an applied job does not go back', () => {
  assert.equal(stageMoveEffect('SAVED', 'shortlisted'), 'move');
  assert.equal(stageMoveEffect('NEW', 'applied'), 'mark-applied');
  assert.equal(stageMoveEffect('SAVED', 'interviewing'), 'mark-applied');
  assert.equal(stageMoveEffect('SAVED', 'withdrawn'), 'mark-applied');
  assert.equal(stageMoveEffect('APPLIED', 'offer'), 'move');
  assert.equal(stageMoveEffect('APPLIED', 'ready'), 'already-applied');
});
