import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonResumeSchema } from '../resume/json-resume';
import { structureFromText } from '../resume/structure-from-text';
import { claimsFromResume, draftsForResume } from './import';

const resume = JsonResumeSchema.parse({
  work: [
    {
      name: 'Acme',
      position: 'Senior Backend Engineer',
      startDate: '2021-03',
      endDate: 'Present',
      highlights: ['Cut p95 latency by 40% with Go and Kafka', 'Mentored 4 engineers'],
    },
  ],
  education: [{ institution: 'Tel Aviv University', area: 'Computer Science', studyType: 'B.Sc.', endDate: '2015' }],
  skills: [{ name: 'Backend', keywords: ['Go', 'Kafka', 'PostgreSQL'] }],
  languages: [{ language: 'Hebrew', fluency: 'Native' }],
  certificates: [{ name: 'AWS Solutions Architect', issuer: 'Amazon', date: '2022' }],
});

test('every role, bullet, degree, skill and language becomes a draft, word for word (ADR 1006)', () => {
  const drafts = claimsFromResume(resume, 'resume #1 v1');
  const texts = drafts.map((d) => [d.fields.type, d.fields.canonicalText]);
  assert.deepEqual(texts, [
    ['experience', 'Senior Backend Engineer at Acme (2021-03–Present)'],
    ['achievement', 'Cut p95 latency by 40% with Go and Kafka'],
    ['achievement', 'Mentored 4 engineers'],
    ['education', 'B.Sc., Computer Science — Tel Aviv University (?–2015)'],
    ['certification', 'AWS Solutions Architect · Amazon · 2022'],
    ['skill', 'Go'],
    ['skill', 'Kafka'],
    ['skill', 'PostgreSQL'],
    ['language', 'Hebrew (Native)'],
  ]);
  const bullet = drafts[1]!.fields;
  assert.equal(bullet.employer, 'Acme');
  assert.equal(bullet.role, 'Senior Backend Engineer');
  assert.deepEqual(bullet.skills, ['Go', 'Kafka']);
  assert.deepEqual(bullet.metrics.map((m) => [m.value, m.unit]), [[40, 'pct']]);
  assert.deepEqual(bullet.evidence, [{ kind: 'resume', source: 'resume #1 v1', quote: 'Cut p95 latency by 40% with Go and Kafka' }]);
});

test('a skill is found only as a whole word: "Go" is not in "Google"', () => {
  const r = JsonResumeSchema.parse({ work: [{ name: 'X', position: 'Y', highlights: ['Worked with Google Cloud'] }], skills: [{ name: 's', keywords: ['Go'] }] });
  assert.deepEqual(claimsFromResume(r, 's')[1]!.fields.skills, []);
});

test('the same line twice is one draft', () => {
  const r = JsonResumeSchema.parse({ work: [{ name: 'A', position: 'B', highlights: ['Shipped X', 'shipped x.'] }] });
  assert.equal(claimsFromResume(r, 's').filter((d) => d.fields.type === 'achievement').length, 1);
});

test('a resume the structure reader cannot section still yields its bullets, in Hebrew, untouched', () => {
  const text = ['ישראל ישראלי', 'מהנדס תוכנה בכיר', '', 'מהנדס תוכנה בכיר, אקמה 2020 - היום', '• הובלתי צוות של 5 מפתחים', '• הקטנתי זמני תגובה ב-30%', '- קצר'].join('\n');
  const drafts = draftsForResume(structureFromText(text), text, 'he');
  assert.deepEqual(drafts.map((d) => d.fields.canonicalText), ['הובלתי צוות של 5 מפתחים', 'הקטנתי זמני תגובה ב-30%']);
  assert.deepEqual(drafts[1]!.fields.metrics.map((m) => [m.value, m.unit]), [[30, 'pct']]);
  assert.equal(drafts[0]!.confidence, 0.5);
});

test('a Hebrew resume with a ניסיון heading is read by role, dates included (ADR 1007)', () => {
  const text = ['ישראל ישראלי', 'מהנדס תוכנה בכיר', '', 'ניסיון', 'מהנדס תוכנה בכיר, אקמה 2020 - היום', '• הובלתי צוות של 5 מפתחים'].join('\n');
  const drafts = draftsForResume(structureFromText(text), text, 'he');
  assert.deepEqual(drafts.map((d) => [d.fields.type, d.fields.canonicalText]), [
    ['experience', 'מהנדס תוכנה בכיר, אקמה (2020–היום)'],
    ['achievement', 'הובלתי צוות של 5 מפתחים'],
  ]);
  assert.equal(drafts[1]!.fields.startDate, '2020');
});

test('prose with no bullets yields its sentences as the least certain drafts', () => {
  const text = 'Jane Example — Backend Engineer.\nBuilt the billing service in Node.js and TypeScript, moved it to PostgreSQL. Cut p95 latency by 40%.';
  const drafts = draftsForResume(structureFromText(text), text, 's').filter((d) => d.fields.type === 'other');
  assert.deepEqual(drafts.map((d) => d.fields.canonicalText), ['Jane Example — Backend Engineer.', 'Built the billing service in Node.js and TypeScript, moved it to PostgreSQL.']);
  assert.ok(drafts.every((d) => d.confidence === 0.3));
});
