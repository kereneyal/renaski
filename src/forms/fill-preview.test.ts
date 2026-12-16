import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { fillCounts, MAX_FIELDS, normaliseLabel, parseFormLines, planFill, type ApprovedAnswer } from './fill-preview';

const ANSWERS: ApprovedAnswer[] = [
  { id: 1, question: 'Why do you want to work here?', text: 'Because the product fits my work.', sensitive: false },
  { id: 2, question: 'Expected salary', text: '20,000 USD a year', sensitive: true },
];

describe('parseFormLines', () => {
  it('reads the label, the required mark, the box kind and the limit', () => {
    const { fields, left } = parseFormLines('Why do you want to work here? * [textarea] max 500\n\nNotice period\n');
    assert.equal(left, 0);
    assert.deepEqual(fields, [
      { label: 'Why do you want to work here?', kind: 'textarea', required: true, maxLength: 500 },
      { label: 'Notice period', kind: 'text', required: false, maxLength: null },
    ]);
  });

  it('keeps a paste past the ceiling out and counts it', () => {
    const text = Array.from({ length: MAX_FIELDS + 5 }, (_, i) => `Field ${i}`).join('\n');
    const { fields, left } = parseFormLines(text);
    assert.equal(fields.length, MAX_FIELDS);
    assert.equal(left, 5);
  });

  it('cuts a label that is too long', () => {
    const { fields } = parseFormLines('a'.repeat(400));
    assert.equal(fields[0]?.label.length, 300);
  });
});

describe('normaliseLabel', () => {
  it('ignores case, accents, punctuation and spacing', () => {
    assert.equal(normaliseLabel('  Expected  Salary?! '), normaliseLabel('expected salary'));
    assert.equal(normaliseLabel('Café — Résumé'), 'cafe resume');
  });
});

describe('planFill', () => {
  it('fills a field only from an exact approved question', () => {
    const planned = planFill(parseFormLines('Why do you want to work here?\nWhy do you want to work here reall?').fields, ANSWERS);
    assert.equal(planned[0]?.status, 'filled');
    assert.equal(planned[0]?.answerId, 1);
    assert.equal(planned[1]?.status, 'empty');
    assert.equal(planned[1]?.value, null);
  });

  it('flags a sensitive answer rather than filling it as plain text', () => {
    const [planned] = planFill(parseFormLines('Expected salary').fields, ANSWERS);
    assert.equal(planned?.status, 'sensitive');
    assert.equal(planned?.value, '20,000 USD a year');
  });

  it('marks an answer longer than the form allows', () => {
    const [planned] = planFill(parseFormLines('Why do you want to work here? [textarea] max 10').fields, ANSWERS);
    assert.equal(planned?.overLimit, true);
    assert.equal(planned?.status, 'filled');
  });

  it('never fills from an answer that is not in the list', () => {
    const planned = planFill(parseFormLines('Anything else?').fields, []);
    assert.equal(planned[0]?.status, 'empty');
  });

  it('counts each status', () => {
    const planned = planFill(parseFormLines('Expected salary *\nWhy do you want to work here? [textarea] max 10\nHobby').fields, ANSWERS);
    assert.deepEqual(fillCounts(planned), { filled: 1, sensitive: 1, empty: 1, overLimit: 1, required: 1 });
  });
});
