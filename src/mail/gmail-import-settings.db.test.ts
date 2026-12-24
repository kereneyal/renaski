import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';

/*
 * The consent and sender form, on a disposable Postgres:
 *   SMOKE_DISPOSABLE_DATABASE=1 GMAIL_IMPORT_TEST_DATABASE_URL=postgresql://…/scratch
 * Nothing here reads Gmail: fetch is replaced by a stub that fails the test if it is called. Without both variables the suite is skipped.
 */

const TEST_URL = process.env.GMAIL_IMPORT_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const NOW = new Date('2026-12-21T12:00:00.000Z');
const ZONE = 'Europe/Berlin';

type Db = typeof import('../db');
type Settings = typeof import('./gmail-import-settings');
type Store = typeof import('./gmail-import-store');

describe('Gmail import settings form on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let form: Settings;
  let store: Store;
  const realFetch = globalThis.fetch;

  before(async () => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    form = require('./gmail-import-settings') as Settings;
    store = require('./gmail-import-store') as Store;
    globalThis.fetch = (async () => {
      throw new Error('the settings form must not call the network');
    }) as typeof fetch;
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await reset();
    await db.prisma.$disconnect();
  });

  const reset = async () => {
    await db.prisma.gmailImportAck.deleteMany({});
    await db.prisma.gmailImportPreview.deleteMany({});
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await db.prisma.event.deleteMany({ where: { action: { in: ['gmail.import.consent', 'gmail.import.revoke', 'gmail.import.allowlist'] } } });
  };
  const counts = async () => ({
    runs: await db.prisma.gmailImportRun.count(),
    jobs: await db.prisma.gmailImportedJob.count(),
    acks: await db.prisma.gmailImportAck.count(),
    previews: await db.prisma.gmailImportPreview.count(),
  });
  const stored = async () => (await store.readImportSettings()).settings;
  const events = (action: string) => db.prisma.event.findMany({ where: { action }, orderBy: { id: 'asc' } });
  const NOTHING = { runs: 0, jobs: 0, acks: 0, previews: 0 };

  it('with the flag off, the form refuses and writes nothing', async () => {
    await reset();
    const result = await form.applyImportSettings({ flag: false, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: true });
    assert.deepEqual(result, { ok: false, reason: 'flag-off', badLines: [] });
    assert.deepEqual((await stored()).allowlist, { senders: [], domains: [] });
    assert.equal((await stored()).consent, null);
    assert.equal((await events('gmail.import.allowlist')).length, 0);
    assert.deepEqual(await counts(), NOTHING);
  });

  it('a bad line refuses the whole list: line numbers only, and nothing is kept from the valid lines', async () => {
    await reset();
    const result = await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'good@example-private.test\n*@example-private.test\n\nalso-bad', consent: true });
    assert.deepEqual(result, { ok: false, reason: 'invalid', badLines: [2, 4] });
    assert.deepEqual((await stored()).allowlist, { senders: [], domains: [] });
    assert.equal((await stored()).consent, null);
    assert.deepEqual(await counts(), NOTHING);
  });

  it('a domain or a wildcard is refused, not saved', async () => {
    await reset();
    assert.deepEqual(await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'example-private.test', consent: false }), { ok: false, reason: 'invalid', badLines: [1] });
    assert.deepEqual(await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: '*@example-private.test', consent: false }), { ok: false, reason: 'invalid', badLines: [1] });
    assert.deepEqual((await stored()).allowlist, { senders: [], domains: [] });
  });

  it('unchecked consent saves the senders and changes no consent; no event is recorded for consent', async () => {
    await reset();
    const result = await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: false });
    assert.deepEqual(result, { ok: true, senders: 1, consent: 'none' });
    assert.equal((await stored()).consent, null);
    assert.deepEqual((await stored()).allowlist.domains, []);
    assert.equal((await events('gmail.import.consent')).length, 0);
    assert.deepEqual(await counts(), NOTHING);
  });

  it('checked consent with messy input: trimmed, lowercased and deduplicated; consent recorded; the allowlist event carries a count only', async () => {
    await reset();
    const result = await form.applyImportSettings({
      flag: true,
      now: NOW,
      timezone: ZONE,
      senders: '  Jobs@Example-Private.Test \r\njobs@example-private.test\n\nalerts@example-private.test',
      consent: true,
    });
    assert.deepEqual(result, { ok: true, senders: 2, consent: 'given' });
    const current = await stored();
    assert.deepEqual(current.allowlist, { senders: ['alerts@example-private.test', 'jobs@example-private.test'], domains: [] });
    assert.ok(current.consent, 'consent is recorded');
    assert.equal(current.consent!.timezone, ZONE);
    assert.equal(current.consent!.firstRunLookbackHours, 168);
    const allowlistEvents = await events('gmail.import.allowlist');
    assert.equal(allowlistEvents.length, 1);
    assert.equal(JSON.stringify(allowlistEvents[0]!.details).includes('example-private'), false, 'no sender address in the activity log');
    assert.deepEqual(await counts(), NOTHING);
  });

  it('saving again with the same consent keeps it, and records no second consent', async () => {
    await reset();
    await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: true });
    const before = await stored();
    const again = await form.applyImportSettings({ flag: true, now: new Date(NOW.getTime() + 3_600_000), timezone: ZONE, senders: 'jobs@example-private.test', consent: true });
    assert.deepEqual(again, { ok: true, senders: 1, consent: 'kept' });
    assert.equal(new Date((await stored()).consent!.consentedAt).getTime(), new Date(before.consent!.consentedAt).getTime());
    assert.equal((await events('gmail.import.consent')).length, 1);
  });

  it('a changed sender list makes the consent stale, so a new one is recorded for the new list', async () => {
    await reset();
    await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: true });
    const again = await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'other@example-private.test', consent: true });
    assert.deepEqual(again, { ok: true, senders: 1, consent: 'given' });
    assert.deepEqual((await stored()).allowlist.senders, ['other@example-private.test']);
    assert.equal((await events('gmail.import.consent')).length, 2);
  });

  it('withdrawing consent keeps the senders, records the withdrawal, and starts nothing', async () => {
    await reset();
    await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: true });
    const withdrawn = await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: 'jobs@example-private.test', consent: false });
    assert.deepEqual(withdrawn, { ok: true, senders: 1, consent: 'withdrawn' });
    assert.equal((await stored()).consent, null);
    assert.deepEqual((await stored()).allowlist.senders, ['jobs@example-private.test']);
    assert.equal((await events('gmail.import.revoke')).length, 1);
    assert.deepEqual(await counts(), NOTHING);
  });

  it('consent without any sender is refused before any write', async () => {
    await reset();
    const result = await form.applyImportSettings({ flag: true, now: NOW, timezone: ZONE, senders: '   \n\n', consent: true });
    assert.deepEqual(result, { ok: false, reason: 'no-senders', badLines: [] });
    assert.equal((await stored()).consent, null);
    assert.deepEqual((await stored()).allowlist.senders, []);
  });

  it('a bad time zone refuses consent before the allowlist is written', async () => {
    await reset();
    const result = await form.applyImportSettings({ flag: true, now: NOW, timezone: 'Not/AZone', senders: 'jobs@example-private.test', consent: true });
    assert.deepEqual(result, { ok: false, reason: 'bad-timezone', badLines: [] });
    assert.deepEqual((await stored()).allowlist.senders, [], 'nothing saved when consent cannot be recorded');
  });
});
