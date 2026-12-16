import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTED_APPLY_STATES,
  buildAssistedApplyPacketPure,
  canTransitionAssistedApply,
  filterConfirmedCareerItemsForApply,
  filterVerifiedClaimsForApply,
} from './assisted-apply';

describe('Assisted Apply Safety Foundation (Phase D)', () => {
  it('excludes SUBMITTED from the state machine and enforces valid transitions', () => {
    assert.equal((ASSISTED_APPLY_STATES as readonly string[]).includes('SUBMITTED'), false);
    assert.equal(canTransitionAssistedApply('READY_FOR_REVIEW', 'APPROVED_FOR_MANUAL_SUBMISSION'), true);
    assert.equal(canTransitionAssistedApply('BLOCKED', 'APPROVED_FOR_MANUAL_SUBMISSION'), false);
    assert.equal(canTransitionAssistedApply('EXPIRED', 'APPROVED_FOR_MANUAL_SUBMISSION'), false);
    assert.equal(canTransitionAssistedApply('CANCELLED', 'READY_FOR_REVIEW'), false);
  });

  it('excludes draft, inferred, unverified, and sensitive Career Master facts', () => {
    const items = filterConfirmedCareerItemsForApply([
      { id: 1, kind: 'role', status: 'confirmed', evidenceLevel: 'user_confirmed', role: 'VP', employer: 'A', text: 'Confirmed' },
      { id: 2, kind: 'role', status: 'draft', evidenceLevel: 'inferred', role: 'VP', employer: 'B', text: 'Inferred' },
      { id: 3, kind: 'gap', status: 'confirmed', evidenceLevel: 'user_confirmed', role: null, employer: null, text: 'Gap' },
    ]);
    assert.deepEqual(items.map((i) => i.id), [1]);

    const claims = filterVerifiedClaimsForApply([
      { id: 10, type: 'metric', canonicalText: '45% ARR', verificationStatus: 'verified', sensitivity: 'normal', externalUseAllowed: true },
      { id: 11, type: 'metric', canonicalText: 'Secret', verificationStatus: 'verified', sensitivity: 'secret', externalUseAllowed: true },
      { id: 12, type: 'metric', canonicalText: 'Draft', verificationStatus: 'draft', sensitivity: 'normal', externalUseAllowed: true },
    ]);
    assert.deepEqual(claims.map((c) => c.id), [10]);
  });

  it('marks packet BLOCKED when resume or confirmed evidence is missing, and READY_FOR_REVIEW when present', () => {
    const blocked = buildAssistedApplyPacketPure({
      jobId: 1,
      title: 'VP Product',
      companyName: 'Acme',
      applyUrl: 'https://example.com/apply',
      jobUpdatedAt: new Date('2026-12-01T00:00:00Z'),
      resumeId: null,
      careerItems: [],
      claims: [],
    });
    assert.equal(blocked.status, 'BLOCKED');
    assert.equal(blocked.readinessChecklist.blockers.length, 2);
    assert.equal(blocked.packetSnapshot.dryRunOnly, true);

    const ready = buildAssistedApplyPacketPure({
      jobId: 1,
      title: 'VP Product',
      companyName: 'Acme',
      applyUrl: 'https://example.com/apply',
      jobUpdatedAt: new Date('2026-12-01T00:00:00Z'),
      resumeId: 5,
      careerItems: [
        { id: 1, kind: 'role', status: 'confirmed', evidenceLevel: 'user_confirmed', role: 'VP', employer: 'PayCo', text: 'Led global fintech payments.' },
      ],
      claims: [],
    });
    assert.equal(ready.status, 'READY_FOR_REVIEW');
    assert.equal(ready.answerDrafts[0]?.sourceRefs[0], 'careerItem:1');
    assert.equal(ready.answerDrafts[1]?.sensitive, true);
    assert.equal(ready.answerDrafts[1]?.requiresUserInput, true);
  });
});
