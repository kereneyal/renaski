import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, ingestRefusals, ISRAEL_SOURCE_REVIEW, mayIngest, type SourceGovernance } from './governance';

const permitted: SourceGovernance = {
  key: 'ats:example',
  name: 'Example ATS board',
  kind: 'ats',
  permission: 'authorized_api',
  operational: 'enabled',
  evidence: { reference: 'vendor API documentation', allowedUse: 'personal job search, stored locally', reviewedAt: '2026-12-29' },
  blocker: null,
};

test('governance: an authorised, evidenced, running source may be read', () => {
  assert.equal(mayIngest(permitted), true);
});

test('governance: permission and operation are separate questions', () => {
  assert.deepEqual(ingestRefusals({ ...permitted, operational: 'disabled' }), ['not-running']);
  assert.equal(mayIngest({ ...permitted, operational: 'degraded' }), true);
  assert.deepEqual(ingestRefusals({ ...permitted, permission: 'unreviewed' }), ['not-authorized']);
});

test('governance: authorised without evidence is refused', () => {
  assert.deepEqual(ingestRefusals({ ...permitted, evidence: null }), ['no-evidence']);
  assert.deepEqual(ingestRefusals({ ...permitted, evidence: { ...permitted.evidence!, reviewedAt: 'last week' } }), ['no-evidence']);
});

test('governance: a social network is never readable, whatever its permission says', () => {
  const s = { ...permitted, kind: 'social_network' as const };
  assert.ok(ingestRefusals(s).includes('blocked-by-policy'));
});

test('governance: restricted and blocked cannot be switched on', () => {
  for (const permission of ['restricted', 'blocked', 'directory_only', 'manual_user_access', 'unreviewed'] as const) {
    const r = activate({ ...permitted, permission, operational: 'disabled' });
    assert.equal(r.ok, false, permission);
  }
  const ok = activate({ ...permitted, operational: 'disabled' });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.next.operational, 'enabled');
});

test('governance: no Israeli portal or social source under review can be read or activated', () => {
  assert.ok(ISRAEL_SOURCE_REVIEW.length >= 10);
  for (const g of ISRAEL_SOURCE_REVIEW) {
    assert.equal(mayIngest(g), false, g.key);
    assert.equal(activate(g).ok, false, g.key);
    assert.ok(g.blocker && g.blocker.length > 0, g.key);
    assert.equal(g.evidence, null, g.key);
  }
  const keys = ISRAEL_SOURCE_REVIEW.map((g) => g.key);
  assert.equal(new Set(keys).size, keys.length);
});
