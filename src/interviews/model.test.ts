import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OfferFieldsSchema, RoundFieldsSchema, cashUsdPerYear, compareOffers, parseDay, thankYouDay, utcToWallTime, wallTimeToUtc } from './model';

const offer = (over: Record<string, unknown> = {}) => OfferFieldsSchema.parse({ baseSalary: 100_000, currency: 'USD', period: 'year', ...over });

test('a round needs a name; the rest is the person’s notes', () => {
  assert.equal(RoundFieldsSchema.safeParse({ name: '', kind: 'screen' }).success, false);
  const r = RoundFieldsSchema.parse({ name: 'Recruiter screen', kind: 'screen', prep: '  ' });
  assert.equal(r.prep, null);
  assert.equal(r.outcome, 'pending');
});

test('cash a year: base over its period plus the yearly bonus, as USD', () => {
  assert.equal(cashUsdPerYear(offer({ bonusAnnual: 20_000 })), 120_000);
  assert.equal(cashUsdPerYear(offer({ baseSalary: 10_000, period: 'month' })), 120_000);
  assert.equal(cashUsdPerYear(offer({ baseSalary: null, bonusAnnual: 5_000 })), null, 'no base, no comparable number');
  assert.equal(OfferFieldsSchema.safeParse({ currency: 'XYZ' }).success, false);
  assert.ok((cashUsdPerYear(offer({ currency: 'ILS', baseSalary: 30_000, period: 'month' })) ?? 0) > 0);
});

test('the comparison: open first, nearest decision first, best cash of the open ones marked', () => {
  const today = new Date('2026-10-22T00:00:00Z');
  const rows = compareOffers(
    [
      offer({ baseSalary: 150_000, status: 'declined' }),
      offer({ baseSalary: 110_000, decisionBy: new Date('2026-10-30T00:00:00Z') }),
      offer({ baseSalary: 120_000, decisionBy: new Date('2026-10-25T00:00:00Z') }),
    ],
    today,
  );
  assert.deepEqual(
    rows.map((r) => [r.offer.baseSalary, r.bestCash, r.daysToDecide]),
    [
      [120_000, true, 3],
      [110_000, false, 8],
      [150_000, false, null],
    ],
  );
  assert.equal(compareOffers([offer()], today)[0]?.bestCash, false, 'one offer has nothing to beat');
});

test('wall time in a zone, both ways, across a change of clocks', () => {
  // Israel: UTC+3 in October before the change, UTC+2 after (2026-10-25).
  assert.equal(wallTimeToUtc('2026-10-22T14:30', 'Asia/Jerusalem')?.toISOString(), '2026-10-22T11:30:00.000Z');
  assert.equal(wallTimeToUtc('2026-11-02T14:30', 'Asia/Jerusalem')?.toISOString(), '2026-11-02T12:30:00.000Z');
  assert.equal(wallTimeToUtc('2026-10-22T14:30', 'UTC')?.toISOString(), '2026-10-22T14:30:00.000Z');
  assert.equal(utcToWallTime(new Date('2026-10-22T11:30:00Z'), 'Asia/Jerusalem'), '2026-10-22T14:30');
  assert.equal(wallTimeToUtc('2026-02-30T10:00', 'UTC'), null);
  assert.equal(wallTimeToUtc('tomorrow', 'UTC'), null);
});

test('the thank-you note is due the day after, by the local day', () => {
  // 23:30 in Jerusalem is still the 22nd there, though it is 20:30 UTC.
  assert.equal(thankYouDay(new Date('2026-10-22T20:30:00Z'), 'Asia/Jerusalem').toISOString(), '2026-10-23T00:00:00.000Z');
  assert.equal(thankYouDay(new Date('2026-10-22T22:30:00Z'), 'Asia/Jerusalem').toISOString(), '2026-10-24T00:00:00.000Z');
  assert.equal(parseDay('2026-10-22')?.toISOString(), '2026-10-22T00:00:00.000Z');
});
