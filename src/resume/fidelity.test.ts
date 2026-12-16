import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addedNumbers, factsIn, lostFacts, readingForm, resumeFacts } from './fidelity';
import { JsonResumeSchema, type JsonResume } from './json-resume';

test('factsIn reads addresses, links, phones, dates and numbers as written', () => {
  const facts = factsIn('dana@example.com · linkedin.com/in/dana · +972 (54) 123-4567 · Mar 2019 \u2013 2024-06 · cut costs by 40% for ₪250,000 and 1,200 users');
  const by = (k: string) => facts.filter((f) => f.kind === k).map((f) => f.text);
  assert.deepEqual(by('email'), ['dana@example.com']);
  assert.deepEqual(by('link'), ['linkedin.com/in/dana']);
  assert.deepEqual(by('phone'), ['+972 (54) 123-4567']);
  assert.deepEqual(by('date'), ['Mar 2019', '2024-06']);
  assert.deepEqual(by('number'), ['40%', '₪250,000', '1,200']);
});

test('a Hebrew month is a date, and the digits of an address are not numbers', () => {
  const facts = factsIn('מרץ 2019 עד היום, a1b2@x9.io');
  assert.deepEqual(
    facts.map((f) => `${f.kind}:${f.text}`),
    ['email:a1b2@x9.io', 'date:מרץ 2019'],
  );
});

test('the reading form drops what a reader does not see', () => {
  assert.equal(readingForm('\u200Fדנה\u00A0 לוי\u200E'), 'דנה לוי');
  assert.equal(readingForm('2019\u20132024'), '2019-2024');
  assert.equal(readingForm('Data\u00ADbase'), 'database');
});

test('lostFacts: a reversed run or a moved country code is a loss, a respaced phone is not', () => {
  const facts = factsIn('Grew revenue 40% with Python, call +1 (612) 555-0144');
  assert.deepEqual(lostFacts(facts, 'Grew revenue %04 with nohtyP, call 612-267-5544 +1').map((f) => f.text), ['+1 (612) 555-0144', '40%']);
  assert.deepEqual(lostFacts(facts, 'Grew revenue 40 % with Python\ncall +16125550144'), []);
});

test('lostFacts: a name broken over two lines still reads', () => {
  const facts = [{ kind: 'name' as const, text: 'חברת אלפא בע"מ' }];
  assert.deepEqual(lostFacts(facts, 'חברת אלפא\nבע"מ'), []);
  assert.equal(lostFacts(facts, 'אפלא תרבח').length, 1);
});

test('addedNumbers names a digit the file invented', () => {
  assert.deepEqual(addedNumbers('5 engineers, 40%', '5 engineers, 04%'), ['04%']);
  assert.deepEqual(addedNumbers('5 engineers, 40%', '5 engineers, 40%'), []);
});

test('resumeFacts takes the names from where a resume keeps them', () => {
  const resume: JsonResume = JsonResumeSchema.parse({
    basics: { name: 'דנה לוי', email: 'dana@example.com' },
    work: [{ name: 'חברת אלפא', position: 'מנהל מוצר', startDate: '2019-03', highlights: ['צוות של 5'] }],
    education: [{ institution: 'אוניברסיטת תל אביב' }],
  });
  const names = resumeFacts(resume).filter((f) => f.kind === 'name').map((f) => f.text);
  assert.deepEqual(names, ['דנה לוי', 'חברת אלפא', 'מנהל מוצר', 'אוניברסיטת תל אביב']);
  assert.ok(resumeFacts(resume).some((f) => f.kind === 'date' && f.text === '2019-03'));
  assert.ok(resumeFacts(resume).some((f) => f.kind === 'number' && f.text === '5'));
});
