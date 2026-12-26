import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPlaceUnverified, placeUnverifiedReason } from './place-unverified';

const israelWorldwide = { countries: ['IL'], regions: ['WORLDWIDE'], residence: 'IL' };
const poland = { countries: ['PL'], regions: [], residence: null };

describe('place-unverified (ADR 1078)', () => {
  it('marks a posting of unknown arrangement placed outside every search', () => {
    const job = { workplace: 'UNKNOWN' as const, countries: ['IN'], regions: [] };
    assert.equal(isPlaceUnverified(job, [israelWorldwide]), true);
    assert.match(placeUnverifiedReason(job, [israelWorldwide]) ?? '', /India/);
  });

  it('is not unverified when one search looks there', () => {
    const job = { workplace: 'UNKNOWN' as const, countries: ['PL'], regions: [] };
    assert.equal(isPlaceUnverified(job, [israelWorldwide, poland]), false);
  });

  it('never marks a known arrangement, an empty place or a search with no place', () => {
    assert.equal(isPlaceUnverified({ workplace: 'ONSITE', countries: ['IN'], regions: [] }, [israelWorldwide]), false);
    assert.equal(isPlaceUnverified({ workplace: 'UNKNOWN', countries: [], regions: [] }, [israelWorldwide]), false);
    assert.equal(isPlaceUnverified({ workplace: 'UNKNOWN', countries: ['IN'], regions: [] }, [{ countries: [], regions: [], residence: null }]), false);
    assert.equal(isPlaceUnverified({ workplace: 'UNKNOWN', countries: ['IN'], regions: [] }, []), false);
  });
});
