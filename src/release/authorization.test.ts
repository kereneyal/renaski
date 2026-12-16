import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTHORIZATION_FORMAT, AUTHORIZATION_TEMPLATE, MAX_AUTHORIZATION_DAYS, authorizationProblems, namesAFixture, parseAuthorization, syntheticMarks, type AuthorizationContext } from './authorization';

/*
 * Every value below is invented for the test: no real image, commit, Team ID or
 * person. A release context and a synthetic one are both exercised, and neither
 * submits anything (authorization.ts has no way to).
 */

const DMG = '5e1b8c2a9f04d7e3b6a1c58f2e9d0b47a3c6e18f5b2d9a0c7e4f1b8a3d6c9e25';
const COMMIT = '9c2e5a8f1b4d7e0a3c6f9b2e5d8a1c4f7b0e3d6a';
const NONCE = '3f9a1c7e5b2d8046a1e9c3b7f5d20864';
const ctx: AuthorizationContext = { run: 'release', dmgSha256: DMG, commit: COMMIT, teamId: 'ABCDE12345', now: '2026-11-25T12:00:00Z', used: new Set(), approvers: new Set(['The Owner']) };
const good = {
  format: AUTHORIZATION_FORMAT,
  purpose: 'release',
  dmgSha256: DMG,
  commit: COMMIT,
  teamId: 'ABCDE12345',
  service: 'apple-notary-service',
  approvedBy: 'The Owner',
  approvedAt: '2026-11-25T09:30:00Z',
  expiresAt: '2026-11-27T09:30:00Z',
  nonce: NONCE,
  submissions: 1,
};
const problems = (raw: unknown, c: AuthorizationContext = ctx): string => authorizationProblems(raw, c).join(' | ');

test('authorization: an exact, current, unused release authorization by a named approver is accepted', () => {
  assert.deepEqual(authorizationProblems(good, ctx), []);
});

test('authorization: missing, malformed, widened or padded documents are refused', () => {
  assert.match(problems(undefined), /no authorization/);
  assert.match(problems(null), /no authorization/);
  assert.match(problems('yes'), /malformed/);
  assert.match(problems({}), /malformed/);
  assert.match(problems(parseAuthorization('not json')), /no authorization/);
  assert.match(problems({ ...good, service: 'anywhere' }), /malformed/);
  assert.match(problems({ ...good, submissions: 2 }), /malformed/);
  assert.match(problems({ ...good, extra: true }), /malformed/);
  assert.match(problems({ ...good, format: 'renaski-notarization-authorization/1' }), /malformed/);
  assert.match(problems({ ...good, purpose: 'anything' }), /malformed/);
  const { purpose: _p, ...noPurpose } = good;
  assert.match(problems(noPurpose), /malformed/);
});

test('authorization: no wildcard and no abbreviation stands in for an exact value', () => {
  for (const over of [{ dmgSha256: '*' }, { dmgSha256: DMG.slice(1) }, { dmgSha256: DMG.toUpperCase() }, { commit: COMMIT.slice(0, 7) }, { commit: '*' }, { teamId: '*' }, { teamId: 'abcde12345' }, { approvedBy: '*' }, { approvedBy: 'anyone' }, { approvedBy: '' }, { nonce: 'short' }, { nonce: '*' }, { approvedAt: '2026-11-25' }, { expiresAt: '2026-11-27T09:30:00+02:00' }]) {
    assert.match(problems({ ...good, ...over }), /malformed/, JSON.stringify(over));
  }
});

test('authorization: a different image, commit or Team ID is refused, each on its own', () => {
  assert.match(problems(good, { ...ctx, dmgSha256: DMG.replace('5e1b', '5e1c') }), /different disk image/);
  assert.match(problems(good, { ...ctx, commit: COMMIT.replace('9c2e', '9c2f') }), /different source commit/);
  assert.match(problems(good, { ...ctx, teamId: 'ZZZZZ99999' }), /different signing Team ID/);
});

test('authorization: stale, future, over-long and inverted times are refused', () => {
  assert.match(problems(good, { ...ctx, now: '2026-11-27T09:30:00Z' }), /expired/);
  assert.match(problems(good, { ...ctx, now: '2026-11-25T09:00:00Z' }), /future/);
  assert.equal(problems(good, { ...ctx, now: '2026-11-25T09:27:00Z' }), '', 'a few minutes of clock skew is not the future');
  assert.match(problems({ ...good, expiresAt: '2026-12-31T00:00:00Z' }, { ...ctx, now: '2026-11-26T00:00:00Z' }), /longer than 7 days/);
  assert.match(problems({ ...good, approvedAt: '2026-11-25T10:00:00Z', expiresAt: '2026-11-25T09:00:00Z' }), /expires before/);
  assert.match(problems({ ...good, approvedAt: '2026-13-45T00:00:00Z' }), /impossible time/);
  assert.equal(MAX_AUTHORIZATION_DAYS, 7);
});

test('authorization: a used one is never good again', () => {
  assert.match(problems(good, { ...ctx, used: new Set([NONCE]) }), /already used/);
});

test('authorization: the approver must be one the release names; none named means nobody can approve', () => {
  assert.match(problems({ ...good, approvedBy: 'Somebody Else' }), /not signed off by a person this release names/);
  assert.match(problems(good, { ...ctx, approvers: new Set() }), /not signed off/);
});

test('authorization: a synthetic document is never accepted as the owner\'s approval of a release', () => {
  assert.match(problems({ ...good, purpose: 'synthetic-test' }), /synthetic authorization is never the owner's approval/);
  // Marked "release", but carrying a fixture's marks: refused all the same.
  const forged = { ...good, approvedBy: 'a dry run (no owner)', teamId: 'XXXXXXXXXX', nonce: '0'.repeat(32) };
  const p = problems(forged, { ...ctx, teamId: 'XXXXXXXXXX', approvers: new Set(['a dry run (no owner)']) });
  assert.match(p, /looks synthetic/);
  assert.match(p, /placeholder Team ID/);
  assert.match(p, /approver that names a fixture/);
  assert.match(p, /nonce no random generator/);
  assert.match(problems({ ...good, commit: 'b'.repeat(40) }, { ...ctx, commit: 'b'.repeat(40) }), /one repeated character/);
});

test('authorization: a rehearsal takes only a synthetic document, so the owner\'s is never spent by one', () => {
  const rehearsal: AuthorizationContext = { ...ctx, run: 'synthetic', approvers: new Set() };
  assert.match(problems(good, rehearsal), /never used by a rehearsal/);
  assert.deepEqual(authorizationProblems({ ...good, purpose: 'synthetic-test', approvedBy: 'a dry run (no owner)' }, rehearsal), []);
});

test('authorization: what counts as a fixture\'s mark', () => {
  assert.deepEqual(syntheticMarks(good), []);
  for (const name of ['Synthetic Owner', 'dry-run', 'Test Approver', 'A fixture', 'simulated', 'placeholder']) assert.ok(namesAFixture(name), name);
  for (const name of ['The Owner', 'Eve Contestant', 'Protestant Reviewer']) assert.ok(!namesAFixture(name), name);
});

test('authorization: the template names every field and fills in none of the exact ones', () => {
  assert.deepEqual(Object.keys(AUTHORIZATION_TEMPLATE).sort(), Object.keys(good).sort());
  assert.match(problems(AUTHORIZATION_TEMPLATE), /malformed/);
});
