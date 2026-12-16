import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { textDirection, withLocale } from '../i18n/locale';

/*
 * The dashboard mirrors for a right-to-left language (Hebrew): the page says
 * `dir="rtl"` and every side is written as a logical class (`ms-2`, `pe-3`,
 * `text-end`, `border-s`, `start-0`), which Tailwind turns into
 * `margin-inline-start` and the like. A physical class (`ml-2`, `text-right`)
 * would stay on the same side in Hebrew and fails here. A plot whose axis is
 * time sets its own `dir="ltr"` and may use either; `left-1/2` with
 * `-translate-x-1/2` centres, which is the same in both directions.
 */

const PHYSICAL = /(?<=["'`\s:])-?(?:(?!left-1\/2)(?:ml|mr|pl|pr|left|right)-(?:\d|px|auto|full|\[)[\w./[\]-]*|text-(?:left|right)|float-(?:left|right)|border-[lr](?:-\d+)?|rounded-(?:[lr]|[tb][lr])(?:-[a-z0-9]+)?)(?=["'`\s])/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(tsx?|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

test('the dashboard writes sides as logical classes, so a Hebrew page mirrors', () => {
  const found: string[] = [];
  for (const f of files(__dirname)) {
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/^\s*(\*|\/\/)/.test(line) || line.includes('dir="ltr"')) return;
        const m = PHYSICAL.exec(line);
        if (m) found.push(`${f.slice(__dirname.length + 1)}:${i + 1} ${m[0]}`);
      });
  }
  assert.deepEqual(found, []);
});

test('Hebrew reads right to left; the other languages left to right', () => {
  assert.equal(textDirection('he'), 'rtl');
  for (const l of ['en', 'uk', 'es', 'fr'] as const) assert.equal(textDirection(l), 'ltr');
  assert.equal(withLocale('he', () => textDirection()), 'rtl');
});
