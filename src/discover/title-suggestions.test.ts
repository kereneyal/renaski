import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTitleSuggestionsPrompt,
  parseTitleSuggestions,
  suggestTitleVariations,
} from './title-suggestions';

describe('buildTitleSuggestionsPrompt', () => {
  it('fences both ROLE SEED and CAREER CONTEXT and puts untrustedDirective in system', () => {
    const { system, user } = buildTitleSuggestionsPrompt({
      seedRole: 'VP Product',
      careerSummary: 'Led B2B SaaS platform product org',
    });
    assert.match(system, /SECURITY — UNTRUSTED INPUT/);
    assert.match(user, /=== BEGIN UNTRUSTED ROLE SEED ===/);
    assert.match(user, /VP Product/);
    assert.match(user, /=== BEGIN UNTRUSTED CAREER CONTEXT ===/);
    assert.match(user, /Led B2B SaaS platform product org/);
  });
});

describe('parseTitleSuggestions', () => {
  it('parses valid JSON reply and rejects malformed replies', () => {
    const ok = parseTitleSuggestions('{"included":["VP Product","Head of Product"],"excluded":["Marketing"]}');
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.data.included, ['VP Product', 'Head of Product']);
      assert.deepEqual(ok.data.excluded, ['Marketing']);
    }
    const bad = parseTitleSuggestions('not json at all');
    assert.equal(bad.ok, false);
  });
});

describe('suggestTitleVariations', () => {
  it('falls back deterministically when no AI runtime is available or complete returns null', async () => {
    const res = await suggestTitleVariations(
      { seedRole: 'Director of Product', careerRoles: ['Group Product Manager'] },
      { complete: async () => null, unparsed: async () => {} },
    );
    assert.equal(res.source, 'deterministic');
    assert.equal(res.model, null);
    assert.ok(res.included.includes('Director of Product'));
    assert.ok(res.included.includes('VP Product'));
    assert.ok(res.excluded.includes('Product Marketing'));
  });

  it('merges AI suggestions with deterministic suggestions when AI replies with valid JSON', async () => {
    const res = await suggestTitleVariations(
      { seedRole: 'VP Product', careerSummary: 'Enterprise SaaS' },
      {
        complete: async () => ({
          text: JSON.stringify({
            included: ['VP of Product Management', 'SVP Product'],
            excluded: ['Customer Support'],
          }),
          providerId: 'anthropic_api',
          model: 'claude-haiku',
          viaFallback: false,
          ledgerIds: [],
        }),
        unparsed: async () => {},
      },
    );
    assert.equal(res.source, 'ai');
    assert.equal(res.model, 'claude-haiku');
    assert.ok(res.included.includes('VP Product'));
    assert.ok(res.included.includes('VP of Product Management'));
    assert.ok(res.included.includes('SVP Product'));
    assert.ok(res.excluded.includes('Customer Support'));
  });
});
