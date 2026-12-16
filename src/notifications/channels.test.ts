import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockTransport, previewOutbox, renderDigest, renderNotice, transportFor } from './channels';
import { defaultNoticePrefs, inboxView, type NoticeRow } from './model';

const NOW = new Date('2026-10-23T10:00:00Z');

const row = (over: Partial<NoticeRow> = {}): NoticeRow => ({
  id: 1,
  kind: 'match',
  title: 'Senior Node.js engineer (remote)',
  company: 'Acme',
  jobId: 7,
  taskId: null,
  fit: 88,
  dueOn: null,
  viaDigest: false,
  deliverAfter: new Date('2026-10-23T09:00:00Z'),
  readAt: null,
  ...over,
});

describe('chat channels: rendering', () => {
  it('escapes every reserved MarkdownV2 character of the data on Telegram', () => {
    const text = renderNotice('telegram', row());
    assert.equal(text.split('\n')[0], '*New match*');
    assert.equal(text.split('\n')[1], 'Senior Node\\.js engineer \\(remote\\)');
    assert.match(text.split('\n')[2]!, /^Acme · Fit 88/);
  });

  it('writes WhatsApp as plain text with the kind in bold', () => {
    const text = renderNotice('whatsapp', row());
    assert.deepEqual(text.split('\n').slice(0, 2), ['*New match*', 'Senior Node.js engineer (remote)']);
  });

  it('cuts a long title before it is escaped, so no escape is cut in half', () => {
    const text = renderNotice('telegram', row({ title: '.'.repeat(500), company: null, fit: null }));
    const title = text.split('\n')[1]!;
    assert.equal(title, `${'\\.'.repeat(199)}…`);
  });

  it('puts a digest in one message with its counts, split only past the limit', () => {
    const notices = [row({ id: 1, viaDigest: true }), row({ id: 2, viaDigest: true, kind: 'pack', title: 'Pack: Acme' })];
    const group = { at: new Date('2026-10-23T08:00:00Z'), notices, counts: { match: 1, pack: 1, 'follow-up': 0 } };
    const [message, ...rest] = renderDigest('whatsapp', group, 'UTC');
    assert.equal(rest.length, 0);
    assert.match(message!, /^\*Digest/);
    assert.match(message!, /• Senior Node\.js engineer \(remote\) · Acme/);
    const many = { ...group, notices: Array.from({ length: 60 }, (_, i) => row({ id: i, title: 'x'.repeat(190) })) };
    const split = renderDigest('telegram', many, 'UTC');
    assert.ok(split.length > 1);
    for (const m of split) assert.ok(m.length <= 4096);
  });
});

describe('chat channels: the transport', () => {
  it('gives an off channel no transport and a preview channel the mock, which never claims to be live', () => {
    assert.equal(transportFor('off'), null);
    const transport = transportFor('preview');
    assert.ok(transport);
    assert.equal(transport.live, false);
  });

  it('keeps what it was handed, in order', async () => {
    const transport = mockTransport();
    await transport.send({ channel: 'telegram', text: 'a' });
    await transport.send({ channel: 'whatsapp', text: 'b' });
    assert.deepEqual(
      transport.sent.map((m) => m.text),
      ['a', 'b'],
    );
  });

  it('previews only the channels switched on, off by default', async () => {
    const prefs = defaultNoticePrefs();
    assert.deepEqual(prefs.channels, { telegram: 'off', whatsapp: 'off' });
    const inbox = inboxView([row()], NOW);
    assert.deepEqual(await previewOutbox(inbox, prefs.channels, 'UTC'), []);
    const out = await previewOutbox(inbox, { telegram: 'off', whatsapp: 'preview' }, 'UTC');
    assert.equal(out.length, 1);
    assert.equal(out[0]!.channel, 'whatsapp');
    assert.equal(out[0]!.messages.length, 1);
  });

  it('draws the newest five notices and the newest digest', async () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => row({ id: i + 1 })),
      row({ id: 20, viaDigest: true, deliverAfter: new Date('2026-10-23T08:00:00Z') }),
      row({ id: 21, viaDigest: true, deliverAfter: new Date('2026-10-22T08:00:00Z') }),
    ];
    const [out] = await previewOutbox(inboxView(rows, NOW), { telegram: 'preview', whatsapp: 'off' }, 'UTC');
    assert.equal(out!.messages.length, 6);
  });
});
