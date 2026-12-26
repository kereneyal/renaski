import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { affectsScore, editBase, editedFields, isEmpty, keepEdited, originalOf, placeLocked, planEdit, planRestore, postingChangedAt, readManualEdits, scoredNow, scorePending, type EditableJob } from './manual-edits';

const NOW = new Date('2026-12-25T10:00:00Z');
const LATER = new Date('2026-12-26T10:00:00Z');

/** A synthetic posting as an aggregator imported it: the company and the country are wrong. */
const imported: EditableJob = {
  title: 'Senior QA Engineer',
  employer: 'Acme Staffing',
  location: 'New York, US',
  workplace: 'HYBRID',
  countries: ['US'],
  regions: [],
  url: 'https://boards.example.com/acme/jobs/1',
  description: 'We test payments software.',
};

describe('manual edits: reading the column', () => {
  it('reads NULL and anything out of shape as no corrections', () => {
    for (const v of [null, undefined, 'x', { v: 2 }, { v: 1, fields: { title: 'oops' } }]) {
      const e = readManualEdits(v);
      assert.equal(isEmpty(e), true);
      assert.deepEqual(editedFields(e), []);
      assert.equal(scorePending(e), false);
    }
  });
});

describe('manual edits: a correction', () => {
  it('corrects the company and keeps the imported name to restore', () => {
    const plan = planEdit(imported, { ...imported, employer: 'Acme Payments' }, readManualEdits(null), NOW);
    assert.deepEqual(plan.changed, ['employer']);
    assert.deepEqual(plan.data, { employer: 'Acme Payments' });
    assert.equal(originalOf(plan.edits, 'employer'), 'Acme Staffing');
    assert.equal(plan.edits.fields.employer?.editedAt, NOW.toISOString());
  });

  it('changes the country from US to Israel: the score is pending and the place is locked', () => {
    const plan = planEdit(imported, { ...imported, location: 'Tel Aviv', countries: ['IL'] }, readManualEdits(null), NOW);
    assert.deepEqual(plan.changed, ['location', 'countries']);
    assert.equal(plan.scoring, true);
    assert.equal(scorePending(plan.edits), true);
    assert.equal(placeLocked(plan.edits), true);
    assert.deepEqual(originalOf(plan.edits, 'countries'), ['US']);
  });

  it('corrects the title: the posting reads as changed for the comparisons', () => {
    const plan = planEdit(imported, { ...imported, title: 'Lead QA Engineer' }, readManualEdits(null), NOW);
    assert.equal(plan.scoring, true);
    assert.deepEqual(postingChangedAt(plan.edits), NOW);
  });

  it('changes the arrangement to remote', () => {
    const plan = planEdit(imported, { ...imported, workplace: 'REMOTE' }, readManualEdits(null), NOW);
    assert.deepEqual(plan.changed, ['workplace']);
    assert.equal(plan.scoring, true);
  });

  it('corrects the link without asking for a new score', () => {
    const plan = planEdit(imported, { ...imported, url: 'https://acme.example/careers/1' }, readManualEdits(null), NOW);
    assert.deepEqual(plan.changed, ['url']);
    assert.equal(plan.scoring, false);
    assert.equal(scorePending(plan.edits), false);
    assert.equal(postingChangedAt(plan.edits), null);
    assert.equal(affectsScore(['url']), false);
  });

  it('changes nothing when nothing changed, the order of the countries included', () => {
    const job = { ...imported, countries: ['US', 'CA'] };
    const plan = planEdit(job, { ...job, countries: ['CA', 'US'] }, readManualEdits(null), NOW);
    assert.deepEqual(plan.changed, []);
    assert.equal(isEmpty(plan.edits), true);
  });

  it('keeps the first original across a second correction', () => {
    const first = planEdit(imported, { ...imported, employer: 'Acme Pay' }, readManualEdits(null), NOW);
    const second = planEdit({ ...imported, employer: 'Acme Pay' }, { ...imported, employer: 'Acme Payments' }, first.edits, LATER);
    assert.equal(originalOf(second.edits, 'employer'), 'Acme Staffing');
    assert.equal(second.edits.fields.employer?.editedAt, LATER.toISOString());
  });

  it('drops the correction when the value is set back to the imported one', () => {
    const first = planEdit(imported, { ...imported, employer: 'Acme Pay' }, readManualEdits(null), NOW);
    const back = planEdit({ ...imported, employer: 'Acme Pay' }, imported, first.edits, LATER);
    assert.deepEqual(editedFields(back.edits), []);
  });

  it('dates the pending score by the latest correction, so a verdict formed before it does not clear it', () => {
    const first = planEdit(imported, { ...imported, title: 'A' }, readManualEdits(null), NOW);
    const second = planEdit({ ...imported, title: 'A' }, { ...imported, title: 'B' }, first.edits, LATER);
    assert.equal(second.edits.scorePendingSince, LATER.toISOString());
    assert.equal(scorePending(scoredNow(second.edits)), false);
  });
});

describe('manual edits: restore', () => {
  it('puts the imported value back and forgets the correction', () => {
    const edited = { ...imported, countries: ['IL'] };
    const plan = planEdit(imported, edited, readManualEdits(null), NOW);
    const restore = planRestore(edited, plan.edits, 'countries', LATER);
    assert.ok(restore);
    assert.deepEqual(restore.data, { countries: ['US'] });
    assert.deepEqual(editedFields(restore.edits), []);
    assert.equal(restore.scoring, true);
  });

  it('has nothing to restore on a field that was never corrected', () => {
    assert.equal(planRestore(imported, readManualEdits(null), 'title', NOW), null);
  });
});

describe('manual edits: a source refresh', () => {
  it('writes what the source changed, never what the person corrected', () => {
    const edits = planEdit(imported, { ...imported, title: 'Lead QA Engineer', employer: 'Acme Payments' }, readManualEdits(null), NOW).edits;
    const fresh = { title: 'Senior QA Engineer (updated)', description: 'New text', employer: 'Acme Staffing', employerKey: 'acme staffing', url: 'https://x.example/1' };
    assert.deepEqual(keepEdited(fresh, edits), { description: 'New text', url: 'https://x.example/1' });
  });

  it('keeps the whole place once any part of it was corrected', () => {
    const edits = planEdit(imported, { ...imported, countries: ['IL'] }, readManualEdits(null), NOW).edits;
    const fresh = { location: 'Paris', workplace: 'ONSITE', countries: ['FR'], regions: ['EU'], locationSource: 'parsed', title: 'x' };
    assert.deepEqual(keepEdited(fresh, edits), { title: 'x' });
  });

  it('passes everything through for a posting nobody corrected', () => {
    const fresh = { title: 'x', location: 'y' };
    assert.deepEqual(keepEdited(fresh, readManualEdits(null)), fresh);
  });
});

describe('manual edits: the page base', () => {
  it('changes whenever an editable value does', () => {
    assert.equal(editBase(imported), editBase({ ...imported }));
    assert.notEqual(editBase(imported), editBase({ ...imported, url: imported.url + '?x' }));
  });
});
