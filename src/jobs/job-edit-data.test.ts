import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '../generated/prisma/client';
import { APPLY_URL_SHORTENED } from '../apply-link';
import { editData } from './job-edit-data';
import { planEdit, readManualEdits, type EditableJob } from './manual-edits';

const NOW = new Date('2026-12-25T10:00:00Z');
const values: EditableJob = {
  title: 'Senior QA Engineer',
  employer: 'Acme Staffing',
  location: 'New York, US',
  workplace: 'HYBRID',
  countries: ['US'],
  regions: [],
  url: 'https://bit.ly/abc',
  description: 'We test payments software.',
};
const row = { id: 9, url: values.url, description: values.description, descriptionOriginal: null, redFlags: ['low-salary', APPLY_URL_SHORTENED], company: { name: 'Remotive', atsType: 'REMOTIVE' as const } };

describe('job edit: the columns a correction writes', () => {
  it('writes the corrected company with its key, and nothing about status, stage or score', () => {
    const plan = planEdit(values, { ...values, employer: 'Acme Payments Ltd' }, readManualEdits(null), NOW);
    const data = editData(row, plan, NOW);
    assert.equal(data.employer, 'Acme Payments Ltd');
    assert.equal(data.employerKey, 'acme payments');
    for (const k of ['status', 'pipelineStage', 'fitScore', 'appliedAt', 'companyId', 'externalId']) assert.equal(k in data, false, k);
  });

  it('keys a company left unnamed by the source row', () => {
    const plan = planEdit(values, { ...values, employer: null }, readManualEdits(null), NOW);
    assert.equal(editData(row, plan, NOW).employerKey, 'remotive');
  });

  it('recomputes the apply-link flags from the new link and keeps the model’s', () => {
    const plan = planEdit(values, { ...values, url: 'https://acme.example/careers/1' }, readManualEdits(null), NOW);
    assert.deepEqual(editData(row, plan, NOW).redFlags, ['low-salary']);
  });

  it('dates a corrected description and keeps the imported text for Restore', () => {
    const plan = planEdit(values, { ...values, description: 'We test payments and lending software.' }, readManualEdits(null), NOW);
    const data = editData(row, plan, NOW);
    assert.equal(data.descriptionOriginal, values.description);
    assert.deepEqual(data.descriptionRefreshedAt, NOW);
    assert.ok(data.descriptionSimhash !== undefined);
  });

  it('clears the column once no correction is left', () => {
    const first = planEdit(values, { ...values, title: 'x' }, readManualEdits(null), NOW);
    const back = planEdit({ ...values, title: 'x' }, values, { ...first.edits, scorePendingSince: null, postingChangedAt: null }, NOW);
    assert.equal(editData(row, { ...back, edits: { ...back.edits, scorePendingSince: null, postingChangedAt: null } }, NOW).manualEdits, Prisma.DbNull);
  });
});
