import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';
import type { PreviewResult } from './gmail-import-run';

/*
 * Preview persistence and approval on a disposable Postgres. Synthetic settings and
 * candidates only. No Gmail, no Keychain, no AI, no scheduler. Skipped without
 * GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1.
 */

const TEST_URL = process.env.GMAIL_IMPORT_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const NOW = new Date('2026-12-22T09:00:00.000Z');
const HOUR = 3_600_000;
const SENDER = 'jobs-alerts@indeed.com';
const QUERY = 'from:alerts';
const LIMITS = { maxMessages: 50, maxCandidates: 50, maxImported: 25 };
const EMPTY_COUNTS = { messages: 1, candidates: 1, imported: 1, review: 0, rejected: 0, duplicate: 0, failed: 0 };

type Db = typeof import('../db');
type Store = typeof import('./gmail-import-store');
type Approval = typeof import('./gmail-import-approval');
type Ack = typeof import('./gmail-import-ack');

const previewFor = (fingerprint: string, parserVersion: string, candidates = 1): PreviewResult => ({
  counts: EMPTY_COUNTS,
  wouldWrite: candidates,
  refused: { unresolvedEmployer: 0 },
  remaining: false,
  fingerprint,
  parserVersion,
  messagesBySource: { indeed: 1, linkedin: 0, himalayas: 0, glassdoor: 0, other: 0 },
  window: { start: '2026-12-21T09:00:00.000Z', end: '2026-12-22T09:00:00.000Z', cursorAt: null },
  previewOnly: [],
  postings: [],
  candidates: Array.from({ length: candidates }, (_, i) => ({
    title: `Synthetic role ${i + 1}`,
    employer: 'Synthetic Works Ltd',
    location: 'Remote',
    source: 'indeed' as const,
    url: `https://www.indeed.com/viewjob?jk=synthe2ecand${i + 1}`,
  })),
});

describe('preview persistence and approval, on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let store: Store;
  let approval: Approval;
  let ack: Ack;

  before(() => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    store = require('./gmail-import-store') as Store;
    approval = require('./gmail-import-approval') as Approval;
    ack = require('./gmail-import-ack') as Ack;
  });

  const reset = async () => {
    await db.prisma.gmailImportPreview.deleteMany({});
    await db.prisma.gmailImportAck.deleteMany({});
    await db.prisma.gmailImportedJob.deleteMany({});
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
  };
  const settingsFor = () => ({ senders: [SENDER], domains: [] as string[] });
  const consent = async () => {
    await store.setImportAllowlist(settingsFor());
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS }), { ok: true });
  };
  const fp = (query = QUERY, allowlist = settingsFor(), limits = LIMITS) => ack.importFingerprint({ query, allowlist, limits });
  const storeValid = async (candidates = 1, now = NOW) => {
    const fingerprint = fp();
    return approval.storePreview({ preview: previewFor(fingerprint, require('./gmail-import-sources').SOURCE_PARSER_VERSION, candidates), now });
  };
  const acks = () => db.prisma.gmailImportAck.count();

  before(async () => { await reset(); });
  after(async () => {
    await reset();
    await db.prisma.$disconnect();
  });

  it('a stored preview shows as valid with its candidates, and nothing is approved yet', async () => {
    await reset();
    await consent();
    const stored = await storeValid(2);
    const view = await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW });
    assert.equal(view.status, 'valid');
    assert.equal(view.approved, false);
    assert.equal(view.preview?.id, stored.id);
    assert.equal(view.preview?.summary.candidates.length, 2);
    assert.equal(view.preview?.summary.candidates[0]?.employer, 'Synthetic Works Ltd');
  });

  it('the stored summary holds candidate fields and counts, never a message body, sender address or token', async () => {
    await reset();
    await consent();
    const stored = await storeValid(1);
    const row = await db.prisma.gmailImportPreview.findUniqueOrThrow({ where: { id: stored.id } });
    assert.ok(!row.summary.includes('@'), 'no address');
    assert.ok(!row.summary.toLowerCase().includes('token'));
    assert.ok(!row.summary.includes('Job description'), 'no body text');
    assert.ok(row.summary.includes('synthe2ecand1'));
  });

  it('approval is refused while the flag is off, and creates nothing', async () => {
    await reset();
    await consent();
    const stored = await storeValid();
    const result = await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: false, now: NOW });
    assert.deepEqual(result, { ok: false, reason: 'flag-off' });
    assert.equal(await acks(), 0);
    assert.equal((await db.prisma.gmailImportPreview.findUniqueOrThrow({ where: { id: stored.id } })).usedAt, null);
  });

  it('approval with consent missing is refused, and creates nothing', async () => {
    await reset();
    await store.setImportAllowlist(settingsFor());
    const stored = await storeValid();
    const result = await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW });
    assert.deepEqual(result, { ok: false, reason: 'no-consent' });
    assert.equal(await acks(), 0);
  });

  it('a valid preview approves once; the approval is then active for the current settings', async () => {
    await reset();
    await consent();
    const stored = await storeValid();
    const result = await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW });
    assert.deepEqual(result, { ok: true, created: true });
    assert.equal(await acks(), 1);
    assert.equal(await ack.hasValidAcknowledgement({ query: QUERY, allowlist: settingsFor(), limits: LIMITS }), true);
    const view = await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW });
    assert.equal(view.approved, true);
    assert.equal(view.status, 'used');
  });

  it('a double submit creates no second approval, and reports the approval already in place', async () => {
    await reset();
    await consent();
    const stored = await storeValid();
    const first = await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW });
    const second = await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW });
    assert.deepEqual(first, { ok: true, created: true });
    assert.deepEqual(second, { ok: true, created: false });
    assert.equal(await acks(), 1, 'exactly one approval');
  });

  it('a preview whose fingerprint is not the one shown is refused', async () => {
    await reset();
    await consent();
    const stored = await storeValid();
    const result = await approval.approvePreview({ previewId: stored.id, shownFingerprint: '0'.repeat(64), query: QUERY, flag: true, now: NOW });
    assert.deepEqual(result, { ok: false, reason: 'fingerprint-mismatch' });
    assert.equal(await acks(), 0);
  });

  it('an expired preview is refused and shows as expired', async () => {
    await reset();
    await consent();
    const stored = await storeValid(1, NOW);
    const later = new Date(NOW.getTime() + 2 * HOUR);
    assert.deepEqual(await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: QUERY, flag: true, now: later }), { ok: false, reason: 'expired' });
    assert.equal((await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: later })).status, 'expired');
    assert.equal(await acks(), 0);
  });

  it('a preview made under gmail-sources-v2 is refused after the move to v3, and writes no acknowledgement', async () => {
    await reset();
    await consent();
    const fingerprint = fp();
    const stored = await approval.storePreview({ preview: previewFor(fingerprint, 'gmail-sources-v2'), now: NOW });
    assert.deepEqual(await approval.approvePreview({ previewId: stored.id, shownFingerprint: fingerprint, query: QUERY, flag: true, now: NOW }), { ok: false, reason: 'parser-updated' });
    assert.equal(await acks(), 0);
  });

  it('a preview made under gmail-sources-v1 is refused after the move to v2, and writes no acknowledgement', async () => {
    await reset();
    await consent();
    const fingerprint = fp();
    const stored = await approval.storePreview({ preview: previewFor(fingerprint, 'gmail-sources-v1'), now: NOW });
    assert.deepEqual(await approval.approvePreview({ previewId: stored.id, shownFingerprint: fingerprint, query: QUERY, flag: true, now: NOW }), { ok: false, reason: 'parser-updated' });
    assert.equal(await acks(), 0);
  });

  it('a preview made by another parser version is refused, and the panel says the parser was updated', async () => {
    await reset();
    await consent();
    const fingerprint = fp();
    const stored = await approval.storePreview({ preview: previewFor(fingerprint, 'gmail-sources-v0'), now: NOW });
    assert.deepEqual(await approval.approvePreview({ previewId: stored.id, shownFingerprint: fingerprint, query: QUERY, flag: true, now: NOW }), { ok: false, reason: 'parser-updated' });
    assert.equal((await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW })).status, 'parser-updated');
    assert.equal(await acks(), 0);
  });

  it('changing the query, the allowlist or a limit cancels the preview: refused and reported as settings changed', async () => {
    await reset();
    await consent();
    const stored = await storeValid();
    assert.deepEqual(await approval.approvePreview({ previewId: stored.id, shownFingerprint: fp(), query: 'from:changed', flag: true, now: NOW }), { ok: false, reason: 'settings-changed' });
    assert.equal((await approval.importPanelView({ query: 'from:changed', allowlist: settingsFor(), limits: LIMITS, now: NOW })).status, 'settings-changed');
    assert.equal((await approval.importPanelView({ query: QUERY, allowlist: { senders: [SENDER, 'extra@linkedin.com'], domains: [] }, limits: LIMITS, now: NOW })).status, 'settings-changed');
    assert.equal((await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: { ...LIMITS, maxMessages: 10 }, now: NOW })).status, 'settings-changed');
    assert.equal(await acks(), 0);
  });

  it('revoking cancels the approval; a new preview is needed to approve again, and the old one is not reusable', async () => {
    await reset();
    await consent();
    const first = await storeValid();
    await approval.approvePreview({ previewId: first.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW });
    assert.equal(await approval.revokeApproval(), 1);
    assert.equal(await ack.hasValidAcknowledgement({ query: QUERY, allowlist: settingsFor(), limits: LIMITS }), false);
    assert.deepEqual(await approval.approvePreview({ previewId: first.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW }), { ok: false, reason: 'used' });
    const second = await storeValid();
    assert.deepEqual(await approval.approvePreview({ previewId: second.id, shownFingerprint: fp(), query: QUERY, flag: true, now: NOW }), { ok: true, created: true });
  });

  it('zero candidates is a valid preview with no candidate rows', async () => {
    await reset();
    await consent();
    const fingerprint = fp();
    await approval.storePreview({ preview: { ...previewFor(fingerprint, require('./gmail-import-sources').SOURCE_PARSER_VERSION, 0), wouldWrite: 0 }, now: NOW });
    const view = await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW });
    assert.equal(view.status, 'valid');
    assert.deepEqual(view.preview?.summary.candidates, []);
  });

  it('more than fifty candidates are capped in the stored summary, and the cap is marked', async () => {
    await reset();
    await consent();
    const fingerprint = fp();
    await approval.storePreview({ preview: previewFor(fingerprint, require('./gmail-import-sources').SOURCE_PARSER_VERSION, 60), now: NOW });
    const view = await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW });
    assert.equal(view.preview?.summary.candidates.length, 50);
    assert.equal(view.preview?.summary.candidatesTruncated, true);
  });

  it('with no consent there is no preview state to approve: the panel reads none', async () => {
    await reset();
    await store.setImportAllowlist(settingsFor());
    const view = await approval.importPanelView({ query: QUERY, allowlist: settingsFor(), limits: LIMITS, now: NOW });
    assert.equal(view.status, 'none');
  });
});
