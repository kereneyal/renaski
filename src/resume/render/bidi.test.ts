import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasRtl, paragraphDirection, visualOrder, visualRuns } from './bidi';

/* Each expectation is the string as it is drawn, left to right. */
describe('visualOrder', () => {
  it('leaves a line with no Hebrew as it was', () => {
    assert.equal(visualOrder('Led a team of 5 engineers (Python).'), 'Led a team of 5 engineers (Python).');
  });

  it('reverses Hebrew words and keeps English words and numbers readable inside them', () => {
    assert.equal(visualOrder('ניהלתי צוות של 5 מהנדסים'), 'םיסדנהמ 5 לש תווצ יתלהינ');
    assert.equal(visualOrder('פיתוח ב-Python ו-Go'), 'Go-ו Python-ב חותיפ');
  });

  it('keeps a percentage, a currency amount and a thousands separator whole', () => {
    assert.equal(visualOrder('חיסכון של 40% בעלות'), 'תולעב 40% לש ןוכסיח');
    assert.equal(visualOrder('תקציב ₪1,200,000'), '₪1,200,000 ביצקת');
  });

  it('mirrors brackets that read right to left', () => {
    assert.equal(visualOrder('מנהל מוצר (בכיר)'), '(ריכב) רצומ להנמ');
  });

  it('places a Hebrew phrase inside an English line the right way round', () => {
    assert.equal(visualOrder('Product manager at מיקרוסופט ישראל'), 'Product manager at לארשי טפוסורקימ');
  });

  it('keeps an English-only line readable in a Hebrew resume', () => {
    assert.equal(visualOrder('SUMMARY', 'rtl'), 'SUMMARY');
    assert.equal(visualOrder('Python, SQL, Jira', 'rtl'), 'Python, SQL, Jira');
  });

  it('follows the paragraph direction it is given for a line that starts with English', () => {
    assert.equal(visualOrder('Candidate Name — מנהל מוצר', 'rtl'), 'רצומ להנמ — Candidate Name');
  });
});

describe('direction', () => {
  it('is the first strong letter’s', () => {
    assert.equal(paragraphDirection('2020 – מנהל'), 'rtl');
    assert.equal(paragraphDirection('Manager, מנהל'), 'ltr');
    assert.equal(paragraphDirection('2020–2023', 'rtl'), 'rtl');
    assert.equal(hasRtl('abc'), false);
    assert.equal(hasRtl('אבג'), true);
  });
});

it('visualRuns cuts a line where its direction changes, and keeps where each piece starts', () => {
  const runs = visualRuns('03/2019 – 06/2024', 'rtl');
  assert.deepEqual(runs.map((r) => r.text), ['06/2024', ' – ', '03/2019']);
  assert.deepEqual(runs.map((r) => r.start), [10, 7, 0]);
  assert.equal(runs.map((r) => r.text).join(''), visualOrder('03/2019 – 06/2024', 'rtl'));
  assert.deepEqual(visualRuns('plain English', 'ltr'), [{ text: 'plain English', start: 0 }]);
});
