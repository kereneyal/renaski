import { test } from 'node:test';
import assert from 'node:assert/strict';
import { structureFromText } from './structure-from-text';

/* A Hebrew resume as plain text (spec §15): its Hebrew headings open the sections they name. */

const TEXT = `דנה לוי
dana@example.com | 050-1234567

תקציר
מנהל מוצר עם 12 שנות ניסיון במוצרי SaaS.

ניסיון תעסוקתי
מנהל מוצר, חברת אלפא
2019 – היום
• ניהלתי צוות של 5 מהנדסים.
• הקטנתי זמן תגובה ב-40%.

השכלה
תואר ראשון במדעי המחשב, אוניברסיטת תל אביב

כישורים
Python, SQL, Jira

שפות
עברית, אנגלית`;

test('a Hebrew resume is read into its sections', () => {
  const r = structureFromText(TEXT);
  assert.equal(r.basics.name, 'דנה לוי');
  assert.match(r.basics.summary ?? '', /12 שנות ניסיון/);
  assert.ok(r.work.length >= 1, 'a role');
  assert.ok(r.work.flatMap((w) => w.highlights).some((h) => h.includes('40%')));
  assert.ok(r.education.length >= 1, 'a degree');
  assert.ok(r.skills.flatMap((s) => s.keywords).includes('Python'));
  assert.ok(r.languages.length >= 1, 'languages');
});
