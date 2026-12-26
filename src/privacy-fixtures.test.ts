import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { describeResult, scanFiles } from './privacy/guard';
import { loadPrivateTerms } from './privacy/terms-source';
import { gitBlobFor, hasPinnedPrivacyReview, PinnedPrivacyReview } from './privacy/review';
import { z } from 'zod';

/*
 * Test fixtures use invented people and companies. When the person has configured private terms (words from
 * their real interviews and career, kept outside Git: PRIVACY_GUARD_TERMS or `.privacy-terms`), this fails on
 * any test file that contains one. With no terms it is SKIPPED, not passed: nothing was checked. The terms are
 * never printed; a finding is a file, a line and the term's number in the list.
 */
function files(dir: string): { file: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' || name === 'i18n' ? [] : files(path);
    return name.endsWith('.test.ts') && name !== 'privacy-fixtures.test.ts' ? [{ file: path, text: readFileSync(path, 'utf8') }] : [];
  });
}

const { terms } = loadPrivateTerms();

test('no test fixture carries a word from the private list', { skip: terms.length === 0 ? 'privacy scan not performed: no private terms configured' : false }, () => {
  const result = scanFiles(files('src'), terms);
  // Public facts (e.g. the copyright notice) can be reviewed only for exact file bytes and lines.
  // There is no manifest in a distributed snapshot; in that case every match still fails.
  if (result.status !== 'found' || !existsSync('publish/manifest.json')) {
    assert.equal(result.status, 'clean', describeResult(result));
    return;
  }
  const manifest = z.object({ version: z.number(), privacyReviewed: z.array(PinnedPrivacyReview) }).safeParse(JSON.parse(readFileSync('publish/manifest.json', 'utf8')));
  assert.ok(manifest.success && manifest.data.version >= 2, 'privacy review requires pinned v2 evidence');
  const reviews = new Map(manifest.data.privacyReviewed.map((r) => [r.path, r]));
  const blocking = result.findings.filter((f) => {
    const review = reviews.get(f.file);
    return !review || !hasPinnedPrivacyReview(f, review, gitBlobFor(readFileSync(f.file)));
  });
  assert.equal(blocking.length, 0, describeResult({ ...result, findings: blocking }));
});
