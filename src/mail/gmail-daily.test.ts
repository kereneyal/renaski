import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GMAIL_DAILY_HOUR,
  GMAIL_DAILY_STALE_MS,
  GMAIL_DAILY_WINDOW_DAYS,
  GMAIL_FIRST_WINDOW_DAYS,
  GMAIL_REVIEW_RETENTION_DAYS,
  automaticState,
  dailyQuery,
  gmailDailyDecision,
  localDayKey,
  retentionCutoff,
  reviewKey,
  type GmailDailyGate,
} from './gmail-daily';

const TZ = 'Europe/Warsaw';
// 2026-12-20 09:30 in Warsaw (UTC+1 in December).
const MORNING = new Date('2026-12-20T08:30:00.000Z');
const BEFORE_HOUR = new Date('2026-12-20T05:30:00.000Z'); // 06:30 Warsaw

const open = (over: Partial<GmailDailyGate> = {}): GmailDailyGate => ({
  now: MORNING,
  timezone: TZ,
  dailyEnabled: true,
  connected: true,
  query: 'from:(jobs@example.com)',
  manualScanOkAt: '2026-12-19T09:00:00.000Z',
  lastRun: null,
  firstRun: false,
  ...over,
});

describe('gmailDailyDecision', () => {
  it('does not run when dailyEnabled is false', () => {
    assert.deepEqual(gmailDailyDecision(open({ dailyEnabled: false })), { run: false, reason: 'off' });
  });

  it('does not run with a blank query, even when connected', () => {
    assert.deepEqual(gmailDailyDecision(open({ query: '   ' })), { run: false, reason: 'no-query' });
  });

  it('does not run without credentials', () => {
    assert.deepEqual(gmailDailyDecision(open({ connected: false })), { run: false, reason: 'waiting' });
  });

  it('waits for the configured local hour', () => {
    assert.equal(GMAIL_DAILY_HOUR, 7);
    assert.deepEqual(gmailDailyDecision(open({ now: BEFORE_HOUR })), { run: false, reason: 'before-hour' });
  });

  it('runs once the local hour has come, with the seven-day window for a first read', () => {
    assert.deepEqual(gmailDailyDecision(open({ firstRun: true })), { run: true, windowDays: GMAIL_FIRST_WINDOW_DAYS });
  });

  it('uses a short window for every read after the first', () => {
    assert.deepEqual(gmailDailyDecision(open({ firstRun: false })), { run: true, windowDays: GMAIL_DAILY_WINDOW_DAYS });
  });

  it('does not run twice on the same local day, so a restart does not repeat it', () => {
    const earlierToday = new Date('2026-12-20T07:05:00.000Z'); // 08:05 Warsaw
    const later = new Date('2026-12-20T16:00:00.000Z');
    assert.deepEqual(
      gmailDailyDecision(open({ now: later, lastRun: { startedAt: earlierToday, status: 'OK' } })),
      { run: false, reason: 'done-today' },
    );
  });

  it('counts a failed run from today as done, so a failing Gmail is not called every hour', () => {
    const earlierToday = new Date('2026-12-20T07:05:00.000Z');
    assert.deepEqual(
      gmailDailyDecision(open({ now: new Date('2026-12-20T14:00:00.000Z'), lastRun: { startedAt: earlierToday, status: 'FAILED' } })),
      { run: false, reason: 'done-today' },
    );
  });

  it('reports a run still in progress as running, not as a second start', () => {
    const started = new Date(MORNING.getTime() - 60_000);
    assert.deepEqual(gmailDailyDecision(open({ lastRun: { startedAt: started, status: 'RUNNING' } })), { run: false, reason: 'running' });
  });

  it('treats a RUNNING row older than the stale limit as crashed, but still done for the day', () => {
    const started = new Date(MORNING.getTime() - GMAIL_DAILY_STALE_MS - 60_000);
    assert.deepEqual(gmailDailyDecision(open({ lastRun: { startedAt: started, status: 'RUNNING' } })), { run: false, reason: 'done-today' });
  });

  it('runs again on the next local day', () => {
    const yesterday = new Date('2026-12-19T07:05:00.000Z');
    assert.equal(gmailDailyDecision(open({ lastRun: { startedAt: yesterday, status: 'OK' } })).run, true);
  });

  it('decides by the local calendar day, not by UTC', () => {
    // 23:30 UTC on 19 Dec is already 20 Dec in Warsaw: a run at 00:30 Warsaw that day is "today".
    const lateUtc = new Date('2026-12-19T23:30:00.000Z');
    assert.equal(localDayKey(lateUtc, TZ), '2026-12-20');
    assert.equal(localDayKey(lateUtc, 'UTC'), '2026-12-19');
  });
});

describe('the automatic read waits for a successful manual scan', () => {
  it('does not run before the first manual scan has finished OK, even when switched on and connected', () => {
    assert.deepEqual(gmailDailyDecision(open({ manualScanOkAt: null })), { run: false, reason: 'needs-manual' });
  });

  it('runs once a manual scan has finished OK', () => {
    assert.equal(gmailDailyDecision(open({ manualScanOkAt: '2026-12-19T09:00:00.000Z' })).run, true);
  });
});

describe('automaticState', () => {
  it('names the one reason the automatic read is not on, in the same order as the decision', () => {
    const done = '2026-12-19T09:00:00.000Z';
    assert.equal(automaticState({ dailyEnabled: false, query: '', manualScanOkAt: done }, false), 'off');
    assert.equal(automaticState({ dailyEnabled: true, query: '', manualScanOkAt: done }, false), 'no-query');
    assert.equal(automaticState({ dailyEnabled: true, query: 'x', manualScanOkAt: done }, false), 'waiting');
    assert.equal(automaticState({ dailyEnabled: true, query: 'x', manualScanOkAt: null }, true), 'needs-manual');
    assert.equal(automaticState({ dailyEnabled: true, query: 'x', manualScanOkAt: done }, true), 'on');
  });
});

describe('the Gmail query and the stored key', () => {
  it('bounds the saved query to the window and keeps the person\'s own words', () => {
    assert.equal(dailyQuery('from:(jobs@example.com)', 2), '(from:(jobs@example.com)) newer_than:2d');
  });

  it('keys a message by a one-way hash, salted per install, never the raw Gmail id', () => {
    const key = reviewKey('install-a', 'gmail-message-id-123');
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.ok(!key.includes('gmail-message-id-123'));
    assert.equal(reviewKey('install-a', 'gmail-message-id-123'), key);
    assert.notEqual(reviewKey('install-b', 'gmail-message-id-123'), key);
  });

  it('sets retention at thirty days before the given instant', () => {
    assert.equal(GMAIL_REVIEW_RETENTION_DAYS, 30);
    assert.equal(retentionCutoff(MORNING).getTime(), MORNING.getTime() - 30 * 86_400_000);
  });
});

describe('the automatic-read code keeps to its rules (static)', () => {
  const files = ['src/mail/gmail-daily.ts', 'src/mail/gmail-review-store.ts', 'src/jobs/gmail-daily-job.ts'];
  const root = join(__dirname, '..', '..');

  it('imports no AI, classifier, job-creation or application code', () => {
    const forbidden = /from '[^']*(ai-provider|ai-runtime|classifier|process-jobs|applications?|approvals?|manual-job|import-job)[^']*'/;
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      assert.doesNotMatch(text, forbidden, file);
    }
  });

  it('writes no network request of its own: Gmail is reached only through the read module', () => {
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      assert.doesNotMatch(text, /\bfetch\(|https?:\/\//, file);
    }
  });
});
