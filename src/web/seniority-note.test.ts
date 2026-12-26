import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { seniorityNote } from './seniority-note';

describe('seniority pills against the picked titles (ONB-003)', () => {
  it('flags Junior and Mid beside director and VP titles', () => {
    assert.equal(seniorityNote(['director-of-product', 'vp-product'], ['junior', 'mid']), 'below-titles');
  });

  it('flags principal beside junior titles', () => {
    assert.equal(seniorityNote(['junior-product-manager'], ['principal']), 'above-titles');
  });

  it('says nothing when the levels meet, or when either side is empty', () => {
    assert.equal(seniorityNote(['senior-product-manager'], ['mid', 'senior']), null);
    assert.equal(seniorityNote(['product-manager'], ['senior']), null);
    assert.equal(seniorityNote([], ['junior']), null);
    assert.equal(seniorityNote(['director-of-product'], []), null);
  });
});
