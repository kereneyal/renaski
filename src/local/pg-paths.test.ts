import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pgPathVerdict, plainPath, unicodePathMessage } from './pg-paths';

const HEBREW = 'C:\\Users\\\u05d1\u05d3\u05d9\u05e7\u05d4\\AppData\\Local\\Renaski Desktop';
const SHORT = 'C:\\Users\\9C5B~1\\AppData\\Local\\RENASK~1';

describe('the paths the built-in Postgres is given on Windows', () => {
  it('an English path with spaces goes as it stands, short name or not', () => {
    assert.deepEqual(pgPathVerdict('C:\\Users\\Dana Levi\\AppData\\Local\\Renaski Desktop', null, false), {
      ok: true,
      path: 'C:\\Users\\Dana Levi\\AppData\\Local\\Renaski Desktop',
      via: 'as-is',
    });
  });

  it('Hebrew, CJK, accents and emoji are not plain', () => {
    for (const name of ['\u05d1\u05d3\u05d9\u05e7\u05d4', '\u6e2c\u8a66', 'J\u00fcrgen', 'Fran\u00e7ois', 'qa \ud83d\ude00', '\u0422\u0435\u0441\u0442']) {
      assert.equal(plainPath(`C:\\Users\\${name}`), false, name);
    }
  });

  it('a Unicode path takes the short path that leads back to it', () => {
    assert.deepEqual(pgPathVerdict(HEBREW, SHORT, true), { ok: true, path: SHORT, via: 'short' });
  });

  it('no short name, or an answer that still carries the letters, is refused', () => {
    assert.deepEqual(pgPathVerdict(HEBREW, null, false), { ok: false, reason: 'no-short-name' });
    assert.deepEqual(pgPathVerdict(HEBREW, HEBREW, true), { ok: false, reason: 'no-short-name' });
  });

  it('a mangled answer ("?" for each letter) is never taken for a path', () => {
    assert.deepEqual(pgPathVerdict(HEBREW, 'C:\\Users\\?????\\AppData\\Local\\RENASK~1', true), { ok: false, reason: 'no-short-name' });
  });

  it('a short path that opens another folder is refused', () => {
    assert.deepEqual(pgPathVerdict(HEBREW, SHORT, false), { ok: false, reason: 'other-folder' });
  });

  it('the message names the folder, says nothing was made, and what works', () => {
    const text = unicodePathMessage(HEBREW, 'no-short-name');
    assert.match(text, /Nothing was created or changed/);
    assert.ok(text.includes(HEBREW));
    assert.match(text, /English letters works/);
    assert.match(unicodePathMessage(HEBREW, 'other-folder'), /does not lead back to the same folder/);
    assert.match(unicodePathMessage(HEBREW, 'no-short-name', 'Access is\n denied'), /\(Windows said: Access is denied\)$/);
    assert.doesNotMatch(unicodePathMessage(HEBREW, 'no-short-name'), /Windows said/);
  });
});
