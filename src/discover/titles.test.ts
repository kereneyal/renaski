import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileTitlePattern,
  matchTitle,
  normalizeTitleText,
  suggestTitleVariationsDeterministic,
} from './titles';

describe('normalizeTitleText', () => {
  it('folds case, punctuation, and R&D abbreviations while preserving Hebrew and digits', () => {
    assert.equal(normalizeTitleText('VP, R&D (Israel)'), 'vp rd israel');
    assert.equal(normalizeTitleText('VP R & D / Engineering'), 'vp rd engineering');
    assert.equal(normalizeTitleText('Sr. Director, Product-Management'), 'sr director product management');
    assert.equal(normalizeTitleText('מנהל/ת מוצר בכיר/ה'), 'מנהל ת מוצר בכיר ה');
  });

  it('preserves wildcard * only when requested', () => {
    assert.equal(normalizeTitleText('director * product', true), 'director * product');
    assert.equal(normalizeTitleText('director * product', false), 'director product');
  });
});

describe('compileTitlePattern & matchTitle — product leadership and wildcard cases', () => {
  const productLeadershipFilter = {
    includedTitles: [
      'VP Product',
      'VP of Product',
      'Head of Product',
      'Director of Product',
      'Product Director',
      'Director * Product',
      'Group Product Manager',
      'Product Lead',
      'Product Manager',
    ],
    excludedTerms: ['Marketing', 'Designer', 'Project Manager', 'Intern'],
  };

  it('matches all core product-leadership title variations', () => {
    const mustMatch = [
      'VP Product',
      'VP of Product',
      'VP Product, Core Platform',
      'Head of Product',
      'Head of Product - AI & Data',
      'Director of Product',
      'Product Director',
      'Director, Product Management',
      'Director of Global Product Management',
      'Group Product Manager',
      'Group Product Manager, Payments',
      'Product Lead',
      'AI Product Lead (Tel Aviv)',
      'Senior Product Manager',
      'Principal Product Manager',
    ];

    for (const title of mustMatch) {
      const res = matchTitle(title, productLeadershipFilter);
      assert.equal(res.accepted, true, `expected "${title}" to be accepted`);
      assert.ok(res.matchedInclude !== null, `expected "${title}" to record matchedInclude`);
      assert.equal(res.matchedExclude, null);
    }
  });

  it('rejects false positives via excludedTerms even when an included phrase appears', () => {
    const mustRejectWithExclude = [
      'Product Marketing Manager',
      'Senior Product Marketing Manager',
      'Director of Product Marketing',
      'Product Designer',
      'Product Manager Intern',
      'Technical Project Manager & Product Owner',
    ];

    for (const title of mustRejectWithExclude) {
      const res = matchTitle(title, productLeadershipFilter);
      assert.equal(res.accepted, false, `expected "${title}" to be rejected`);
      assert.ok(res.matchedExclude !== null, `expected "${title}" to report matchedExclude`);
    }
  });

  it('enforces whole-word boundaries so short acronyms never match inside words', () => {
    const filter = { includedTitles: ['PM', 'AI', 'QA'], excludedTerms: [] };
    assert.equal(matchTitle('Development Manager', filter).accepted, false);
    assert.equal(matchTitle('Customer Success', filter).accepted, false);
    assert.equal(matchTitle('Senior PM (Platform)', filter).accepted, true);
    assert.equal(matchTitle('Lead AI Engineer', filter).accepted, true);
    assert.equal(matchTitle('QA Engineer', filter).accepted, true);
  });

  it('supports wildcard * matching 0 to 3 intervening words', () => {
    const pat = compileTitlePattern('director * product');
    assert.ok(pat);
    assert.equal(pat.test(normalizeTitleText('Director Product')), true); // 0 intervening words
    assert.equal(pat.test(normalizeTitleText('Director of Product')), true); // 1 intervening word
    assert.equal(pat.test(normalizeTitleText('Director, B2B Cloud Product')), true); // 2 intervening words
    assert.equal(pat.test(normalizeTitleText('Director of Global Enterprise Product')), true); // 3 intervening words
    assert.equal(pat.test(normalizeTitleText('Director of Very Large Global Enterprise Product')), false); // 4 intervening words
  });

  it('handles abbreviations, punctuation, and seniority qualifiers', () => {
    const filter = {
      includedTitles: ['VP R&D', 'Sr * Product Manager'],
      excludedTerms: ['Junior'],
    };
    assert.equal(matchTitle('VP, R & D (Israel)', filter).accepted, true);
    assert.equal(matchTitle('Sr. Technical Product Manager', filter).accepted, true);
    assert.equal(matchTitle('Junior Product Manager', filter).accepted, false);
  });

  it('handles Hebrew job titles and gender-slash variations on Unicode word boundaries', () => {
    const filter = {
      includedTitles: ['מנהל מוצר', 'מנהל * מוצר'],
      excludedTerms: ['שיווק'],
    };
    assert.equal(matchTitle('מנהל מוצר בכיר', filter).accepted, true);
    // "מנהל/ת מוצר" normalizes to "מנהל ת מוצר", matched by "מנהל * מוצר"
    assert.equal(matchTitle('מנהל/ת מוצר', filter).accepted, true);
    assert.equal(matchTitle('מנהל מוצר שיווק', filter).accepted, false);
  });

  it('rejects when includedTitles is empty or title is blank', () => {
    assert.equal(matchTitle('VP Product', { includedTitles: [], excludedTerms: [] }).accepted, false);
    assert.equal(matchTitle('   ', { includedTitles: ['VP Product'], excludedTerms: [] }).accepted, false);
  });
});

describe('suggestTitleVariationsDeterministic', () => {
  it('returns product leadership variations and sensible exclusions for Head of Product', () => {
    const out = suggestTitleVariationsDeterministic('Head of Product');
    assert.ok(out.included.includes('Head of Product'));
    assert.ok(out.included.includes('VP Product'));
    assert.ok(out.included.includes('Director of Product'));
    assert.ok(out.included.includes('Group Product Manager'));
    assert.ok(out.excluded.includes('Product Marketing'));
  });

  it('synthesizes seniority variations for an uncommon custom role', () => {
    const out = suggestTitleVariationsDeterministic('Developer Advocate');
    assert.ok(out.included.includes('Developer Advocate'));
    assert.ok(out.included.includes('Senior Developer Advocate'));
    assert.ok(out.included.includes('Lead Developer Advocate'));
  });
});
