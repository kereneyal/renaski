import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ScoreBreakdown } from '../resume/score';
import { ceilingFloor, compareStop, DEFAULT_MIN_CEILING, livenessStop, reassessCeilingStop, runVerdict, verifyStop } from './gate';

const breakdown = (over: Partial<ScoreBreakdown> = {}): ScoreBreakdown => ({
  v: 6,
  keywordPts: 40,
  keywordMax: 60,
  keywordEarned: 40,
  keywordTotal: 60,
  alignmentPts: 30,
  alignmentMax: 40,
  penalty: 0,
  primaryTotal: 3,
  primaryPresent: 3,
  cap: null,
  score: 70,
  ceiling: 90,
  alignment: null,
  ...over,
});

const compare = (b: Partial<ScoreBreakdown>, hard: Parameters<typeof compareStop>[0]['hard'] = []) =>
  compareStop({ breakdown: breakdown(b), hard, minCeiling: DEFAULT_MIN_CEILING });

test('only a posting known to be gone stops before any AI', () => {
  assert.deepEqual(livenessStop({ liveness: 'expired', label: 'The board no longer lists it' }), {
    stop: 'closed',
    why: 'The board no longer lists it',
  });
  assert.equal(livenessStop({ liveness: 'uncertain', label: 'Could not check' }), null);
  assert.equal(livenessStop({ liveness: 'active', label: 'Listed' }), null);
});

test('the ceiling decides, not the score: a low score editing can lift goes on', () => {
  assert.equal(compare({ score: 44, ceiling: 88 }), null);
  assert.equal(compare({ score: 75, ceiling: 75 }), null);
});

test('a ceiling under the recommended floor stops, and names the core stack when that is the reason', () => {
  assert.deepEqual(compare({ score: 30, ceiling: 49, primaryPresent: 1, primaryTotal: 4 }), {
    stop: 'low-ceiling',
    why: 'Editing can take this resume to 49 at most, because it shows 1 of the 4 core technologies the posting requires. A pack is recommended from 75',
  });
  assert.equal(compare({ score: 60, ceiling: 70 })?.why, 'Editing can take this resume to 70 at most. A pack is recommended from 75');
});

test('a row stored before the ceiling existed is judged on its score', () => {
  assert.equal(compare({ score: 80, ceiling: undefined }), null);
  assert.equal(compare({ score: 60, ceiling: undefined })?.stop, 'low-ceiling');
});

test('a failed requirement stops whatever the ceiling; an unanswered one does not', () => {
  const stop = compare({ ceiling: 100 }, [
    { requirement: 'US work authorization', status: 'unknown', note: null },
    { requirement: 'Based in the EU', status: 'fail', note: 'the resume places the candidate in Texas' },
  ]);
  assert.deepEqual(stop, { stop: 'failed-gate', why: 'Based in the EU — the resume places the candidate in Texas' });
  assert.equal(compare({ ceiling: 100 }, [{ requirement: '5+ years', status: 'unknown', note: null }]), null);
  assert.equal(compare({ ceiling: 100 }, [{ requirement: 'A degree', status: 'fail', note: null }])?.why, 'A degree');
});

test('a fake stops, a skip stops, a caution goes on', () => {
  assert.equal(verifyStop({ verdict: 'fake', recommendation: 'skip', summary: 'Asks for payment' })?.stop, 'fake');
  assert.deepEqual(verifyStop({ verdict: 'legit', recommendation: 'skip', summary: 'Re-posted since March' }), {
    stop: 'skip',
    why: 'Re-posted since March',
  });
  assert.equal(verifyStop({ verdict: 'suspicious', recommendation: 'caution', summary: 'Thin footprint' }), null);
  assert.equal(verifyStop({ verdict: 'legit', recommendation: 'apply', summary: 'Listed on the careers page' }), null);
});

test('a run the shutdown cut into goes back in the queue, whatever it returned', () => {
  const done = { stopping: false, error: null, stopped: false, made: true };
  assert.equal(runVerdict(done), 'ready');
  assert.equal(runVerdict({ ...done, error: 'the comparison failed' }), 'failed');
  assert.equal(runVerdict({ ...done, stopped: true, made: false }), 'stopped');
  assert.equal(runVerdict({ ...done, made: false }), 'failed');
  // A company check killed mid-call leaves a pack that looks finished: it is not announced as ready.
  assert.equal(runVerdict({ ...done, stopping: true }), 'requeue');
  assert.equal(runVerdict({ ...done, stopping: true, error: 'stopped: Renaski is shutting down' }), 'requeue');
  assert.equal(runVerdict({ ...done, stopping: true, stopped: true, made: false }), 'requeue');
});

test('the floor is a recommendation: prepared anyway, only the ceiling stops nothing', () => {
  assert.equal(ceilingFloor(false), DEFAULT_MIN_CEILING);
  assert.equal(ceilingFloor(true), 0);
  const low = breakdown({ score: 48, ceiling: 70, primaryTotal: 2, primaryPresent: 1 });
  assert.equal(compareStop({ breakdown: low, hard: [], minCeiling: ceilingFloor(false) })?.stop, 'low-ceiling');
  assert.equal(compareStop({ breakdown: low, hard: [], minCeiling: ceilingFloor(true) }), null);
  // A requirement the posting gates on and the resume fails still stops a pack prepared anyway.
  const hard = [{ requirement: 'Work authorization in the EU', status: 'fail', note: null }] as Parameters<typeof compareStop>[0]['hard'];
  assert.equal(compareStop({ breakdown: low, hard, minCeiling: ceilingFloor(true) })?.stop, 'failed-gate');
});

test('the low-ceiling sentence states the numbers and decides nothing', () => {
  const why = compare({ score: 48, ceiling: 70, primaryTotal: 2, primaryPresent: 1 })?.why ?? '';
  assert.match(why, /70/);
  assert.match(why, /1 of the 2 core technologies/);
  assert.match(why, /recommended from 75/);
  assert.doesNotMatch(why, /worth/i);
});

test('a corrected comparison lifts a low-ceiling stop, rewrites its numbers, or leaves it', () => {
  const stored = compare({ ceiling: 70, primaryPresent: 1, primaryTotal: 2 })!;
  const input = (b: Partial<ScoreBreakdown>) => ({ breakdown: breakdown(b), hard: [], minCeiling: DEFAULT_MIN_CEILING });
  const pack = { stop: stored.stop, why: stored.why };

  const cleared = reassessCeilingStop(pack, input({ ceiling: 88, primaryPresent: 0, primaryTotal: 0 }));
  assert.equal(cleared.kind, 'cleared');
  assert.match(cleared.kind === 'cleared' ? cleared.why : '', /88.*75/);

  const lower = reassessCeilingStop(pack, input({ ceiling: 72, primaryPresent: 0, primaryTotal: 0 }));
  assert.equal(lower.kind, 'why');
  assert.doesNotMatch(lower.kind === 'why' ? lower.why : '', /core technologies/);

  assert.equal(reassessCeilingStop(pack, input({ ceiling: 70, primaryPresent: 1, primaryTotal: 2 })).kind, 'same', 'idempotent');
  assert.equal(reassessCeilingStop({ stop: 'closed', why: 'gone' }, input({ ceiling: 99 })).kind, 'same', 'only a ceiling stop is read again');
  assert.equal(reassessCeilingStop({ stop: null, why: 'x' }, input({ ceiling: 99 })).kind, 'same', 'a lifted stop stays lifted');
  // "Prepare it anyway" lifts the floor for that run; a stop under a waived floor is read under the same floor.
  assert.equal(reassessCeilingStop(pack, { ...input({ ceiling: 70 }), minCeiling: ceilingFloor(true) }).kind, 'cleared');
});
