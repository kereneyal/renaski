import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateAdaptiveSuggestionsPure,
  type AdaptiveBehaviorSample,
  type AdaptiveProfileSnapshot,
} from './adaptive';

function makeProfile(): AdaptiveProfileSnapshot {
  return {
    id: 1,
    includedTitles: ['VP Product'],
    excludedTerms: [],
    seniority: ['vp', 'director'],
    workplace: ['HYBRID', 'REMOTE', 'ONSITE'],
  };
}

describe('Discover adaptive learning pure rules (Phase C)', () => {
  const now = new Date('2026-12-03T12:00:00Z');

  it('requires minimum evidence threshold (>= 3) before suggesting', () => {
    const samples: AdaptiveBehaviorSample[] = [
      {
        resultId: 1,
        state: 'SAVED',
        dismissReason: null,
        title: 'Head of Product',
        normalizedTitle: 'head of product',
        employerName: 'Acme',
        seniority: 'head',
        workplace: 'HYBRID',
        actionAt: new Date('2026-12-01T10:00:00Z'),
      },
      {
        resultId: 2,
        state: 'SAVED',
        dismissReason: null,
        title: 'Head of Product',
        normalizedTitle: 'head of product',
        employerName: 'Beta',
        seniority: 'head',
        workplace: 'HYBRID',
        actionAt: new Date('2026-12-02T10:00:00Z'),
      },
    ];
    assert.equal(generateAdaptiveSuggestionsPure(makeProfile(), samples, { now }).length, 0);
  });

  it('suggests add_title on >= 3 uncontradicted saves and suppresses contradicted or rejected keys', () => {
    const samples: AdaptiveBehaviorSample[] = [1, 2, 3].map((id) => ({
      resultId: id,
      state: 'SAVED',
      dismissReason: null,
      title: 'Chief Product Officer',
      normalizedTitle: 'chief product officer',
      employerName: `Co-${id}`,
      seniority: 'c_level',
      workplace: 'HYBRID',
      actionAt: new Date('2026-12-01T10:00:00Z'),
    }));

    const out = generateAdaptiveSuggestionsPure(makeProfile(), samples, { now });
    assert.equal(out.length, 1);
    assert.equal(out[0]?.kind, 'add_title');
    assert.equal(out[0]?.payload.value, 'Chief Product Officer');

    // Suppressed when already rejected
    const sup = generateAdaptiveSuggestionsPure(makeProfile(), samples, {
      now,
      suppressedKeys: new Set(['add_title:chief product officer']),
    });
    assert.equal(sup.length, 0);

    // Contradicted when same title was also dismissed twice recently
    const contradicted = generateAdaptiveSuggestionsPure(
      makeProfile(),
      [
        ...samples,
        { ...samples[0]!, resultId: 4, state: 'DISMISSED', dismissReason: 'wrong_role' },
        { ...samples[0]!, resultId: 5, state: 'DISMISSED', dismissReason: 'wrong_role' },
      ],
      { now },
    );
    assert.equal(contradicted.filter((s) => s.kind === 'add_title').length, 0);
  });

  it('uses dismissal reasons accurately (wrong_role vs company/salary) and adjusts workplace', () => {
    const samples: AdaptiveBehaviorSample[] = [
      // 3 wrong_role dismissals with "recruiter"
      ...[1, 2, 3].map((id) => ({
        resultId: id,
        state: 'DISMISSED' as const,
        dismissReason: 'wrong_role',
        title: 'Technical Recruiter',
        normalizedTitle: 'technical recruiter',
        employerName: `Co-${id}`,
        seniority: null,
        workplace: 'HYBRID' as const,
        actionAt: new Date('2026-12-01T10:00:00Z'),
      })),
      // 3 company dismissals should NOT generate an exclusion
      ...[4, 5, 6].map((id) => ({
        resultId: id,
        state: 'DISMISSED' as const,
        dismissReason: 'company',
        title: 'Platform Manager',
        normalizedTitle: 'platform manager',
        employerName: `BadCo-${id}`,
        seniority: null,
        workplace: 'HYBRID' as const,
        actionAt: new Date('2026-12-01T10:00:00Z'),
      })),
      // 3 location dismissals for ONSITE
      ...[7, 8, 9].map((id) => ({
        resultId: id,
        state: 'DISMISSED' as const,
        dismissReason: 'location',
        title: 'VP Product',
        normalizedTitle: 'vp product',
        employerName: `OnsiteCo-${id}`,
        seniority: 'vp',
        workplace: 'ONSITE' as const,
        actionAt: new Date('2026-12-01T10:00:00Z'),
      })),
    ];

    const out = generateAdaptiveSuggestionsPure(makeProfile(), samples, { now });
    const kinds = out.map((s) => `${s.kind}:${s.payload.value}`).sort();
    assert.ok(kinds.includes('add_exclusion:recruiter'));
    assert.ok(kinds.includes('adjust_workplace:ONSITE'));
    assert.ok(!kinds.some((k) => k.includes('platform')));
  });
});
