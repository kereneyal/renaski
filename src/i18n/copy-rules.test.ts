import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MESSAGE_KEYS, ownMessage } from './catalog.js';
import { LOCALES, PSEUDO_LOCALE, SOURCE_LOCALE, type Locale } from './locale.js';
import { brokenRules, hebrewSlashForm, outsideQuotes, readable, readsAsEnglishCopy } from './copy-rules.js';

/*
 * The writing guide held by code (docs/writing-guide.md). A missing key is
 * catalog.test.ts's; this file catches what reaches a page looking finished:
 * an English sentence copied into another catalog, and the punctuation and
 * template patterns the guide rules out, each in the context it names.
 *
 * Two lists are a ratchet (copy-baseline.json): what was already so when the
 * rule came in. A new entry fails; an entry that is fixed must leave the list.
 */

const LANGUAGES = (Object.keys(LOCALES) as Locale[]).filter((l) => l !== PSEUDO_LOCALE);
const TRANSLATIONS = LANGUAGES.filter((l) => l !== SOURCE_LOCALE);

interface Baseline {
  sameAsEnglish: Record<string, string[]>;
  hebrewSlashForms: string[];
}
const BASELINE = JSON.parse(readFileSync(join(__dirname, 'copy-baseline.json'), 'utf8')) as Baseline;

const msg = (l: Locale, k: (typeof MESSAGE_KEYS)[number]): string => ownMessage(l, k) ?? '';

describe('the copy helpers', () => {
  it('fills arguments, keeps a plural branch\'s words and drops tags', () => {
    assert.equal(readable('Hi {name}'), 'Hi X');
    assert.match(readable('{n, plural, one {# job} other {# jobs}} left'), /jobs/);
    assert.equal(readable('<b>Saved</b>.'), 'Saved.');
  });
  it('reads a quotation as a literal, not as the message\'s voice', () => {
    assert.equal(outsideQuotes('add "!" to mark it').includes('!'), false);
    assert.equal(outsideQuotes('додайте «!»').includes('!'), false);
  });
  it('tells a copied English sentence from a name kept as it is', () => {
    assert.equal(readsAsEnglishCopy('Save the file', 'Save the file'), true);
    assert.equal(readsAsEnglishCopy('{n} · PDF', '{n} · PDF'), true);
    assert.equal(readsAsEnglishCopy('12 / 34', '12 / 34'), false);
    assert.equal(readsAsEnglishCopy('Save', 'Зберегти'), false);
  });
  it('finds a gendered slash form in Hebrew, and not a path or a fraction', () => {
    assert.equal(hebrewSlashForm('ייבא/י את המסמך'), true);
    assert.equal(hebrewSlashForm('איפה את/ה גר/ה'), true);
    assert.equal(hebrewSlashForm('אפשר לייבא את המסמך'), false);
    assert.equal(hebrewSlashForm('3/5 · /companies'), false);
  });
  it('reads each rule in its context', () => {
    assert.deepEqual(brokenRules('en', 'x.y', 'Please try again.'), ['filler-en']);
    assert.deepEqual(brokenRules('he', 'x.y', 'Please'), []);
    assert.deepEqual(brokenRules('uk', 'contacts.skeleton.recruiter', 'Вітаю, {name}!'), []);
    assert.deepEqual(brokenRules('uk', 'x.y', 'Готово!'), ['exclamation']);
    assert.deepEqual(brokenRules('fr', 'x.y', 'Chargement...'), ['ellipsis']);
    assert.deepEqual(brokenRules('en', 'x.y', 'Renaski - a system'), ['spaced-hyphen']);
    assert.deepEqual(brokenRules('he', 'x.y', 'להעלות רזומה'), ['glossary-he']);
  });
});

describe('every catalog keeps the writing guide', () => {
  for (const locale of LANGUAGES) {
    it(`${locale}: no message breaks a punctuation or template rule`, () => {
      const broken = MESSAGE_KEYS.flatMap((k) => brokenRules(locale, k, msg(locale, k)).map((r) => `${k} (${r})`));
      assert.deepEqual(broken, [], `docs/writing-guide.md: ${broken.join(', ')}`);
    });
  }

  for (const locale of TRANSLATIONS) {
    it(`${locale}: no new message falls back silently to the English words`, () => {
      const known = new Set(BASELINE.sameAsEnglish[locale] ?? []);
      const copied = MESSAGE_KEYS.filter((k) => readsAsEnglishCopy(msg('en', k), msg(locale, k)));
      const fresh = copied.filter((k) => !known.has(k));
      assert.deepEqual(fresh, [], `${locale} repeats the English of: ${fresh.join(', ')}. Translate it, or, for a name kept as it is, add the key to copy-baseline.json`);
      const fixed = [...known].filter((k) => !copied.includes(k as (typeof MESSAGE_KEYS)[number]));
      assert.deepEqual(fixed, [], `translated now; take them out of copy-baseline.json: ${fixed.join(', ')}`);
    });
  }

  it('he: no new message addresses the reader with a gendered slash form', () => {
    const known = new Set(BASELINE.hebrewSlashForms);
    const found = MESSAGE_KEYS.filter((k) => hebrewSlashForm(msg('he', k)));
    const fresh = found.filter((k) => !known.has(k));
    assert.deepEqual(fresh, [], `write these impersonally ("אפשר…", "יש ל…"): ${fresh.join(', ')}`);
    const fixed = [...known].filter((k) => !found.includes(k as (typeof MESSAGE_KEYS)[number]));
    assert.deepEqual(fixed, [], `rewritten now; take them out of copy-baseline.json: ${fixed.join(', ')}`);
  });

  it('he: the fixed product terms are the glossary\'s', () => {
    const fixed: [string, string][] = [
      ['nav.resumes', 'קורות חיים'],
      ['nav.letter', 'מכתב מקדים'],
      ['nav.jobs', 'משרות'],
      ['nav.applications', 'מועמדויות'],
      ['nav.settings', 'הגדרות'],
      ['nav.activity', 'יומן פעילות'],
    ];
    for (const [key, term] of fixed) assert.ok(msg('he', key as (typeof MESSAGE_KEYS)[number]).includes(term), `${key} should use ${term}`);
  });
});
