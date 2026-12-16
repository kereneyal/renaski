// The BigInt defect (fixed in ADR 1005 addendum, see exact.ts). These two tests state the fact that caused it:
// a JSON number cannot hold an integer past 2^53. The fix reads such values as strings, tested in exact.test.ts
// and format.test.ts, and the database round trip is `npm run drill:bigint`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const ABOVE_2_53 = 1234567890123456789n;
const MAX_BIGINT = 9223372036854775807n;

test('finding: a bigint above 2^53 read through JSON.parse loses its low digits (reproduction)', () => {
  const parsed = JSON.parse(`[{"id":${ABOVE_2_53}}]`) as { id: number }[];
  assert.equal(String(parsed[0]?.id), '1234567890123456800', 'the value the old backup kept');
  assert.notEqual(String(parsed[0]?.id), ABOVE_2_53.toString());
});

test('finding: 2^63 − 1 is not representable as a number either (reproduction)', () => {
  const parsed = JSON.parse(`[{"id":${MAX_BIGINT}}]`) as { id: number }[];
  assert.notEqual(String(parsed[0]?.id), MAX_BIGINT.toString());
});

test('fixed: the exact text of a bigint past 2^53 survives a JSON string', () => {
  const parsed = JSON.parse(`[{"id":"${ABOVE_2_53}"}]`) as { id: string }[];
  assert.equal(parsed[0]?.id, ABOVE_2_53.toString());
});
