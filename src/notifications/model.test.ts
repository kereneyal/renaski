import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentHourStart,
  dayInZone,
  defaultNoticePrefs,
  followUpEvents,
  followUpKey,
  hourLabel,
  inQuietHours,
  inboxView,
  matchKey,
  nextHourStart,
  packKey,
  parseNoticePrefs,
  planNotice,
  prefsFromForm,
  channelsFromForm,
  type NoticeEvent,
  type NoticePrefs,
  type NoticeRow,
} from './model';

const match = (over: Partial<NoticeEvent> = {}): NoticeEvent => ({
  kind: 'match',
  key: 'match:1',
  title: 'Backend engineer',
  company: 'Acme',
  jobId: 1,
  taskId: null,
  fit: 80,
  dueOn: null,
  ...over,
});

const prefs = (over: Partial<NoticePrefs> = {}): NoticePrefs => ({ ...defaultNoticePrefs(), ...over });

const row = (over: Partial<NoticeRow> = {}): NoticeRow => ({
  id: 1,
  kind: 'match',
  title: 'x',
  company: null,
  jobId: 1,
  taskId: null,
  fit: 80,
  dueOn: null,
  viaDigest: false,
  deliverAfter: new Date('2026-10-23T10:00:00Z'),
  readAt: null,
  ...over,
});

describe('notice preferences', () => {
  it('defaults: matches and packs at once, follow-ups in the digest, no quiet hours', () => {
    const p = defaultNoticePrefs();
    assert.deepEqual(p.modes, { match: 'instant', pack: 'instant', 'follow-up': 'digest' });
    assert.equal(p.quiet.enabled, false);
    assert.equal(p.minFit, null);
    assert.equal(p.digestHour, 8);
  });

  it('reads a stored value that no longer parses as the defaults', () => {
    assert.deepEqual(parseNoticePrefs({ modes: { match: 'loud' } }), defaultNoticePrefs());
    assert.deepEqual(parseNoticePrefs(null), defaultNoticePrefs());
    assert.equal(parseNoticePrefs({ digestHour: 9 }).digestHour, 9);
  });

  it('reads the form whole, and refuses one field it cannot read', () => {
    const form = { 'mode.match': 'digest', 'mode.pack': 'off', 'mode.follow-up': 'instant', minFit: '75', quiet: 'on', quietFrom: '22', quietTo: '7', digestHour: '9' };
    assert.deepEqual(prefsFromForm(form), {
      modes: { match: 'digest', pack: 'off', 'follow-up': 'instant' },
      minFit: 75,
      quiet: { enabled: true, from: 22, to: 7 },
      digestHour: 9,
    });
    assert.equal(prefsFromForm({ ...form, minFit: '' })?.minFit, null);
    assert.equal(prefsFromForm({ ...form, quiet: undefined })?.quiet.enabled, false);
    assert.equal(prefsFromForm({ ...form, minFit: '101' }), null);
    assert.equal(prefsFromForm({ ...form, quietTo: '24' }), null);
    assert.equal(prefsFromForm({ ...form, 'mode.pack': 'loud' }), null);
  });

  it('reads the channel flags, and nothing but off or preview', () => {
    assert.deepEqual(channelsFromForm({ 'channel.telegram': 'preview', 'channel.whatsapp': 'off' }), { telegram: 'preview', whatsapp: 'off' });
    assert.equal(channelsFromForm({ 'channel.telegram': 'live', 'channel.whatsapp': 'off' }), null);
    assert.equal(channelsFromForm({ 'channel.telegram': 'preview' }), null);
  });

  it('writes an hour as 07:00', () => {
    assert.equal(hourLabel(7), '07:00');
    assert.equal(hourLabel(22), '22:00');
  });
});

describe('quiet hours', () => {
  const quiet = { enabled: true, from: 22, to: 7 };
  it('wraps past midnight, the end hour excluded', () => {
    assert.equal(inQuietHours(23, quiet), true);
    assert.equal(inQuietHours(3, quiet), true);
    assert.equal(inQuietHours(7, quiet), false);
    assert.equal(inQuietHours(21, quiet), false);
  });
  it('a daytime stretch, off, and equal ends are not quiet', () => {
    assert.equal(inQuietHours(13, { enabled: true, from: 12, to: 14 }), true);
    assert.equal(inQuietHours(14, { enabled: true, from: 12, to: 14 }), false);
    assert.equal(inQuietHours(23, { ...quiet, enabled: false }), false);
    assert.equal(inQuietHours(5, { enabled: true, from: 5, to: 5 }), false);
  });
});

describe('the clock in a zone', () => {
  it('finds the next turn of an hour, later today or tomorrow', () => {
    const now = new Date('2026-10-23T20:10:00Z'); // 23:10 in Jerusalem (UTC+3)
    assert.equal(nextHourStart(now, 'Asia/Jerusalem', 7).toISOString(), '2026-10-24T04:00:00.000Z');
    assert.equal(nextHourStart(now, 'UTC', 21).toISOString(), '2026-10-23T21:00:00.000Z');
  });
  it('lands on a half-hour zone at its own turn', () => {
    const now = new Date('2026-10-23T00:00:00Z'); // 05:30 in Kolkata
    assert.equal(nextHourStart(now, 'Asia/Kolkata', 8).toISOString(), '2026-10-23T02:30:00.000Z');
  });
  it('follows a DST change: the day after Jerusalem leaves summer time', () => {
    // Israel leaves DST on 2026-10-25 at 02:00 local; 08:00 is UTC+2 then.
    const now = new Date('2026-10-24T22:00:00Z');
    assert.equal(nextHourStart(now, 'Asia/Jerusalem', 8).toISOString(), '2026-10-25T06:00:00.000Z');
  });
  it('the start of the current hour, and the day', () => {
    assert.equal(currentHourStart(new Date('2026-10-23T05:47:00Z'), 'Asia/Jerusalem').toISOString(), '2026-10-23T05:00:00.000Z');
    assert.equal(currentHourStart(new Date('2026-10-23T03:10:00Z'), 'Asia/Kolkata').toISOString(), '2026-10-23T02:30:00.000Z');
    assert.equal(dayInZone(new Date('2026-10-23T22:30:00Z'), 'Asia/Jerusalem'), '2026-10-24');
    assert.equal(dayInZone(new Date('2026-10-23T22:30:00Z'), 'UTC'), '2026-10-23');
  });
});

describe('planNotice', () => {
  const zone = 'UTC';
  const noon = new Date('2026-10-23T12:20:00Z');

  it('instant shows now, off is never stored', () => {
    assert.deepEqual(planNotice(match(), prefs(), noon, zone), { deliverAfter: noon, viaDigest: false });
    assert.equal(planNotice(match(), prefs({ modes: { ...defaultNoticePrefs().modes, match: 'off' } }), noon, zone), null);
  });

  it('a match under the lowest fit, or with no fit, is no notice', () => {
    assert.equal(planNotice(match({ fit: 60 }), prefs({ minFit: 70 }), noon, zone), null);
    assert.equal(planNotice(match({ fit: null }), prefs({ minFit: 70 }), noon, zone), null);
    assert.notEqual(planNotice(match({ fit: 70 }), prefs({ minFit: 70 }), noon, zone), null);
    // The floor is about matches only.
    assert.notEqual(planNotice(match({ kind: 'pack', fit: null }), prefs({ minFit: 70 }), noon, zone), null);
  });

  it('in quiet hours it waits for their end', () => {
    const night = new Date('2026-10-23T23:30:00Z');
    const plan = planNotice(match(), prefs({ quiet: { enabled: true, from: 22, to: 7 } }), night, zone);
    assert.deepEqual(plan, { deliverAfter: new Date('2026-10-24T07:00:00Z'), viaDigest: false });
  });

  it('a digest notice waits for the digest hour, or joins the one in progress', () => {
    const followUp = match({ kind: 'follow-up', fit: null });
    assert.deepEqual(planNotice(followUp, prefs(), noon, zone), { deliverAfter: new Date('2026-10-24T08:00:00Z'), viaDigest: true });
    const during = new Date('2026-10-23T08:40:00Z');
    assert.deepEqual(planNotice(followUp, prefs(), during, zone), { deliverAfter: new Date('2026-10-23T08:00:00Z'), viaDigest: true });
  });

  it('quiet hours do not move a digest', () => {
    const night = new Date('2026-10-23T23:30:00Z');
    const plan = planNotice(match({ kind: 'follow-up' }), prefs({ quiet: { enabled: true, from: 22, to: 9 } }), night, zone);
    assert.deepEqual(plan, { deliverAfter: new Date('2026-10-24T08:00:00Z'), viaDigest: true });
  });
});

describe('what counts as the same notice', () => {
  it('a cross-listed copy shares its original role key', () => {
    assert.equal(matchKey(5, null), 'match:5');
    assert.equal(matchKey(9, 5), matchKey(5, null));
  });
  it('a pack prepared again is a new notice; a follow-up moved to another day too', () => {
    assert.notEqual(packKey(1, new Date('2026-10-23T10:00:00Z')), packKey(1, new Date('2026-10-24T10:00:00Z')));
    assert.notEqual(followUpKey(3, '2026-10-23'), followUpKey(3, '2026-10-24'));
  });
  it('follow-ups due today or earlier become events; later ones wait', () => {
    const events = followUpEvents(
      [
        { id: 1, title: 'Call back', dueOn: '2026-10-20', jobId: 4 },
        { id: 2, title: 'Send thanks', dueOn: '2026-10-23', jobId: null },
        { id: 3, title: 'Later', dueOn: '2026-10-24', jobId: null },
      ],
      '2026-10-23',
    );
    assert.deepEqual(
      events.map((e) => [e.key, e.kind, e.jobId, e.taskId]),
      [
        ['follow-up:1:2026-10-20', 'follow-up', 4, 1],
        ['follow-up:2:2026-10-23', 'follow-up', null, 2],
      ],
    );
  });
});

describe('inboxView', () => {
  const now = new Date('2026-10-23T12:00:00Z');
  it('splits due notices into the list and digest groups, and counts what waits', () => {
    const digestAt = new Date('2026-10-23T08:00:00Z');
    const inbox = inboxView(
      [
        row({ id: 1, deliverAfter: new Date('2026-10-23T09:00:00Z') }),
        row({ id: 2, deliverAfter: new Date('2026-10-23T11:00:00Z'), readAt: now }),
        row({ id: 3, kind: 'follow-up', viaDigest: true, deliverAfter: digestAt }),
        row({ id: 4, kind: 'pack', viaDigest: true, deliverAfter: digestAt }),
        row({ id: 5, deliverAfter: new Date('2026-10-24T07:00:00Z') }),
        row({ id: 6, viaDigest: true, deliverAfter: new Date('2026-10-24T08:00:00Z') }),
      ],
      now,
    );
    assert.deepEqual(inbox.instant.map((r) => r.id), [2, 1]);
    assert.equal(inbox.digests.length, 1);
    assert.deepEqual(inbox.digests[0]!.notices.map((r) => r.id).sort(), [3, 4]);
    assert.deepEqual(inbox.digests[0]!.counts, { match: 0, pack: 1, 'follow-up': 1 });
    assert.equal(inbox.unread, 3);
    assert.equal(inbox.waiting, 2);
    assert.equal(inbox.nextAt?.toISOString(), '2026-10-24T07:00:00.000Z');
  });
  it('an empty inbox', () => {
    assert.deepEqual(inboxView([], now), { instant: [], digests: [], unread: 0, waiting: 0, nextAt: null });
  });
});
