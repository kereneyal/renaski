import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { changeNeedsApproval, changedFields, ClaimFieldsSchema, describeChange, metricsIn, nextClaimStatus, normalizeFields, textKey, usableExternally } from './model';

const fields = (over: Record<string, unknown> = {}) => ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Cut p95 latency by 40% for 2M users', ...over });

describe('claims (ADR 1006)', () => {
  it('only the person verifies; a system change to a verified claim needs approval', () => {
    assert.equal(nextClaimStatus('draft', 'verify'), 'verified');
    assert.equal(nextClaimStatus('verified', 'verify'), null);
    assert.equal(nextClaimStatus('verified', 'reject'), null, 'a verified fact is retired, not rejected');
    assert.equal(nextClaimStatus('verified', 'retire'), 'retired');
    assert.equal(nextClaimStatus('retired', 'restore'), 'draft', 'a restored fact is reviewed again');
    assert.equal(changeNeedsApproval('verified', 'ai'), true);
    assert.equal(changeNeedsApproval('verified', 'import'), true);
    assert.equal(changeNeedsApproval('verified', 'user'), false);
    assert.equal(changeNeedsApproval('draft', 'ai'), false);
  });

  it('a fact is used outside only when verified, normal and allowed', () => {
    const c = { verificationStatus: 'verified' as const, sensitivity: 'normal' as const, externalUseAllowed: true };
    assert.equal(usableExternally(c), true);
    assert.equal(usableExternally({ ...c, verificationStatus: 'draft' }), false);
    assert.equal(usableExternally({ ...c, sensitivity: 'confidential' }), false);
    assert.equal(usableExternally({ ...c, externalUseAllowed: false }), false);
  });

  it('confidential and secret facts never allow outside use, whatever was ticked', () => {
    assert.equal(normalizeFields(fields({ sensitivity: 'secret', externalUseAllowed: true })).externalUseAllowed, false);
    assert.equal(normalizeFields(fields({ sensitivity: 'normal', externalUseAllowed: true })).externalUseAllowed, true);
  });

  it('normalizing drops duplicate skills and a variant equal to the text', () => {
    const n = normalizeFields(fields({ skills: ['Go', 'go', 'Kafka'], approvedVariants: ['Cut p95 latency by 40% for 2M users', 'Reduced p95 latency 40%'] }));
    assert.deepEqual(n.skills, ['go', 'Kafka']);
    assert.deepEqual(n.approvedVariants, ['Reduced p95 latency 40%']);
  });

  it('reads the numbers a fact states, with units, and leaves years alone', () => {
    assert.deepEqual(
      metricsIn('Cut p95 latency by 40% for 2M users and saved $120,000 in 2023').map((m) => [m.value, m.unit]),
      [[40, 'pct'], [2, 'm'], [120000, 'money']],
    );
    assert.deepEqual(metricsIn('הובלתי צוות של 12 מפתחים'), [{ value: 12, unit: 'count', text: '12' }]);
  });

  it('the same fact in other spacing, case or punctuation is one fact; Hebrew points too', () => {
    assert.equal(textKey('Led a team of 5.'), textKey('  led a TEAM of 5 '));
    assert.notEqual(textKey('Led a team of 5'), textKey('Led a team of 6'));
    assert.equal(textKey('ניהלתי צוות'), textKey('נִיהַלְתִּי צוות'));
  });

  it('a change says which fields moved, before and after', () => {
    const a = fields();
    const b = fields({ canonicalText: 'Cut p95 latency by 35% for 2M users' });
    assert.deepEqual(changedFields(a, b), ['canonicalText']);
    assert.match(describeChange(a, b), /before: "Cut p95 latency by 40%[\s\S]*after: {2}"Cut p95 latency by 35%/);
    assert.deepEqual(changedFields(a, a), []);
  });

  it('refuses an empty fact and an unknown kind', () => {
    assert.throws(() => ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: '   ' }));
    assert.throws(() => ClaimFieldsSchema.parse({ type: 'opinion', canonicalText: 'x' }));
  });
});
