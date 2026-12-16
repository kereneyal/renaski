import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isVagueLocation,
  matchesDiscoveryLocation,
  resolveDiscoveryLocation,
} from './location-primary';

describe('isVagueLocation', () => {
  it('identifies blank, arrangement-only, and generic multi-location placeholders as vague', () => {
    for (const text of ['', '   ', 'Remote', 'Hybrid', 'On-site', 'Multiple Locations', 'Global', 'Anywhere', 'Worldwide']) {
      assert.equal(isVagueLocation(text), true, `expected "${text}" to be vague`);
    }
  });

  it('treats concrete cities and countries as non-vague', () => {
    for (const text of ['Tel Aviv, Israel', 'Paris, France', 'Herzliya', 'תל אביב', 'New York, NY', 'Remote - Israel']) {
      assert.equal(isVagueLocation(text), false, `expected "${text}" to be non-vague`);
    }
  });
});

describe('resolveDiscoveryLocation — primary-first rule and Israel detection', () => {
  it('resolves Israeli cities in English, transliterations, and Hebrew', () => {
    const cases: [string, string][] = [
      ['Tel Aviv, Israel', 'Tel Aviv'],
      ['Tel-Aviv', 'Tel Aviv'],
      ['TLV', 'Tel Aviv'],
      ['תל אביב', 'Tel Aviv'],
      ['Herzliya Pituach', 'Herzliya'],
      ['הרצליה', 'Herzliya'],
      ["Ra'anana, Israel", "Ra'anana"],
      ['רעננה', "Ra'anana"],
      ['Petah Tikva', 'Petah Tikva'],
      ['פתח תקווה', 'Petah Tikva'],
      ['Haifa', 'Haifa'],
      ['חיפה', 'Haifa'],
      ['Jerusalem', 'Jerusalem'],
      ['ירושלים', 'Jerusalem'],
      ['Yokneam', 'Yokneam'],
      ['יקנעם', 'Yokneam'],
      ['Rehovot', 'Rehovot'],
      ['Ramat Gan', 'Ramat Gan'],
      ['Kfar Saba', 'Kfar Saba'],
      ['Hod Hasharon', 'Hod Hasharon'],
      ['Beer Sheva', "Be'er Sheva"],
      ['Caesarea', 'Caesarea'],
    ];

    for (const [raw, expectedCity] of cases) {
      const res = resolveDiscoveryLocation({ primaryLocation: raw });
      assert.deepEqual(res.countries, ['IL'], `expected "${raw}" to resolve to IL`);
      assert.equal(res.city, expectedCity, `expected "${raw}" to resolve city "${expectedCity}"`);
    }
  });

  it('ignores secondary offices when the primary location is concrete (Paris primary + Tel Aviv office → FR, never IL)', () => {
    const resolved = resolveDiscoveryLocation({
      primaryLocation: 'Paris, France',
      secondaryLocations: ['Tel Aviv, Israel', 'London, UK'],
      rawLocation: 'Paris, France; Tel Aviv, Israel; London, UK',
    });

    assert.deepEqual(resolved.countries, ['FR']);
    assert.equal(resolved.city, 'Paris');
    assert.equal(resolved.confidence, 'parsed_primary');
    assert.equal(matchesDiscoveryLocation(resolved, { countries: ['IL'] }), false);
    assert.equal(matchesDiscoveryLocation(resolved, { countries: ['FR'] }), true);
  });

  it('extracts only the first semicolon-delimited primary segment when primaryLocation contains a semicolon list', () => {
    const resolved = resolveDiscoveryLocation({
      primaryLocation: 'New York, NY; Tel Aviv, Israel',
    });
    assert.deepEqual(resolved.countries, ['US']);
    assert.equal(matchesDiscoveryLocation(resolved, { countries: ['IL'] }), false);
  });

  it('falls back to secondaryLocations ONLY when primaryLocation is empty or vague', () => {
    const resolved = resolveDiscoveryLocation({
      primaryLocation: 'Multiple Locations',
      secondaryLocations: ['Tel Aviv, Israel (Hybrid)'],
      rawLocation: 'Multiple Locations; Tel Aviv, Israel (Hybrid)',
    });
    assert.deepEqual(resolved.countries, ['IL']);
    assert.equal(resolved.city, 'Tel Aviv');
    assert.equal(resolved.workplace, 'HYBRID');
    assert.equal(resolved.confidence, 'parsed_full');
    assert.equal(matchesDiscoveryLocation(resolved, { countries: ['IL'] }), true);
  });

  it('never matches a bare "Remote" or unknown location against an Israel country filter', () => {
    const bareRemote = resolveDiscoveryLocation({ primaryLocation: 'Remote' });
    assert.deepEqual(bareRemote.countries, []);
    assert.equal(bareRemote.workplace, 'REMOTE');
    assert.equal(matchesDiscoveryLocation(bareRemote, { countries: ['IL'] }), false);

    const unknownPlace = resolveDiscoveryLocation({
      primaryLocation: 'Narnia Office',
      secondaryLocations: ['Tel Aviv, Israel'],
    });
    assert.deepEqual(unknownPlace.countries, []);
    assert.equal(unknownPlace.confidence, 'unknown');
    assert.equal(matchesDiscoveryLocation(unknownPlace, { countries: ['IL'] }), false);
  });

  it('matches Remote - Israel properly when primaryLocation specifies Israel', () => {
    const remoteIl = resolveDiscoveryLocation({ primaryLocation: 'Remote - Israel' });
    assert.deepEqual(remoteIl.countries, ['IL']);
    assert.equal(remoteIl.workplace, 'REMOTE');
    assert.equal(matchesDiscoveryLocation(remoteIl, { countries: ['IL'], workplace: ['REMOTE', 'HYBRID'] }), true);
    assert.equal(matchesDiscoveryLocation(remoteIl, { countries: ['IL'], workplace: ['ONSITE'] }), false);
  });

  it('resolves Zscaler and Israeli city formats to IL while keeping Illinois cities in US', () => {
    const zscaler = resolveDiscoveryLocation({ primaryLocation: 'Tel Aviv-Yafo Municipality, ISR' });
    assert.deepEqual(zscaler.countries, ['IL']);
    assert.equal(zscaler.city, 'Tel Aviv');
    assert.equal(matchesDiscoveryLocation(zscaler, { countries: ['IL'] }), true);

    for (const ilPlace of [
      ['Herzliya', 'Herzliya'],
      ['Petah Tikva', 'Petah Tikva'],
      ['Tel Aviv-Yafo', 'Tel Aviv'],
    ] as const) {
      const res = resolveDiscoveryLocation({ primaryLocation: ilPlace[0] });
      assert.deepEqual(res.countries, ['IL']);
      assert.equal(res.city, ilPlace[1]);
    }

    for (const usIllinois of ['Chicago, IL', 'Champaign, IL, USA', 'Illinois']) {
      const res = resolveDiscoveryLocation({ primaryLocation: usIllinois });
      assert.deepEqual(res.countries, ['US']);
      assert.equal(matchesDiscoveryLocation(res, { countries: ['IL'] }), false);
    }

    for (const unknown of ['Unknown', 'ISR']) {
      const res = resolveDiscoveryLocation({ primaryLocation: unknown });
      assert.deepEqual(res.countries, []);
      assert.equal(res.confidence, 'unknown');
      assert.equal(matchesDiscoveryLocation(res, { countries: ['IL'] }), false);
    }
  });
});
