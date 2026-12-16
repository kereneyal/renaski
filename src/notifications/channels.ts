import type { MessageKey } from '../i18n/catalog';
import { formatDateTime } from '../i18n/format';
import { t } from '../i18n/t';
import { escapeMarkdownV2 } from '../notify/markup';
import { packMessages } from '../notify/pack';
import { CHAT_CHANNELS, type ChannelMode, type ChatChannel, type DigestGroup, type Inbox, type NoticeKind, type NoticePrefs, type NoticeRow } from './model';

/*
 * Chat channels for the local notices (ADR 1028), behind a flag and preview
 * only. A notice is rendered as Telegram (MarkdownV2) or WhatsApp (its plain
 * text with `*bold*`) would carry it, and handed to a transport — and the one
 * transport there is records what it was given. No token, no number, no
 * account, no request: `ChannelTransport.live` is the literal `false`, so a
 * transport that would send does not compile until an ADR changes that type.
 * Pure but for the mock's own array.
 */

/** Both channels refuse a longer message whole. */
const MAX_CHAT_CHARS = 4096;
/** A title is the poster's text: cut before it is escaped, so an escape is never cut in half. */
const MAX_DATA_CHARS = 200;
/** The preview draws the newest of each, not the whole inbox. */
const PREVIEW_INSTANT = 5;
const PREVIEW_DIGESTS = 1;

const KIND_LABEL: Record<NoticeKind, MessageKey> = {
  match: 'notices.kind.match',
  pack: 'notices.kind.pack',
  'follow-up': 'notices.kind.followUp',
};

interface ChannelStyle {
  /** What the channel does to a run of text so it stays text. */
  escape: (text: string) => string;
  bold: (inner: string) => string;
}

const STYLE: Record<ChatChannel, ChannelStyle> = {
  telegram: { escape: escapeMarkdownV2, bold: (inner) => `*${inner}*` },
  // WhatsApp has no escape character: a `*` in a title may bolden a word on the phone, and that is all it can do.
  whatsapp: { escape: (text) => text, bold: (inner) => `*${inner}*` },
};

const clip = (text: string): string => (text.length > MAX_DATA_CHARS ? `${text.slice(0, MAX_DATA_CHARS - 1)}…` : text);

function when(at: Date, zone: string): string {
  return formatDateTime(at, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function detail(row: NoticeRow): string | null {
  if (row.kind === 'match' && row.fit !== null) return t('notices.fit', { n: row.fit });
  if (row.kind === 'pack') return t('notices.packReady');
  if (row.kind === 'follow-up' && row.dueOn) return t('notices.dueOn', { day: formatDateTime(new Date(`${row.dueOn}T00:00:00Z`), { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }) });
  return null;
}

/** One notice as the channel writes it: its kind in bold, the title, then the company and what it is about. */
export function renderNotice(channel: ChatChannel, row: NoticeRow): string {
  const { escape, bold } = STYLE[channel];
  const meta = [row.company === null ? null : clip(row.company), detail(row)].filter((part): part is string => part !== null);
  return [bold(escape(t(KIND_LABEL[row.kind]))), escape(clip(row.title)), ...(meta.length > 0 ? [escape(meta.join(' · '))] : [])].join('\n');
}

/** A digest as one message, or as many as the limit needs: the heading, the counts, then a line a notice. */
export function renderDigest(channel: ChatChannel, group: DigestGroup, zone: string): string[] {
  const { escape, bold } = STYLE[channel];
  const header = [
    bold(escape(t('notices.digestAt', { when: when(group.at, zone) }))),
    escape(t('notices.digestCounts', { matches: group.counts.match, packs: group.counts.pack, followUps: group.counts['follow-up'] })),
  ].join('\n');
  const lines = group.notices.map((row) => escape(`• ${clip(row.title)}${row.company === null ? '' : ` · ${clip(row.company)}`}`));
  return packMessages(header, lines, '\n', MAX_CHAT_CHARS);
}

export interface ChannelMessage {
  channel: ChatChannel;
  text: string;
}

/** Where a rendered message goes. `live: false` is the whole promise: no implementation may reach a network. */
export interface ChannelTransport {
  readonly live: false;
  send(message: ChannelMessage): Promise<void>;
}

export interface MockTransport extends ChannelTransport {
  readonly sent: readonly ChannelMessage[];
}

/** The only transport: it keeps what it was handed, in order, and nothing leaves the process. */
export function mockTransport(): MockTransport {
  const sent: ChannelMessage[] = [];
  return {
    live: false,
    sent,
    send: async (message) => {
      sent.push(message);
    },
  };
}

/** A flag that is off gets no transport; `preview` gets the mock. There is no third answer. */
export function transportFor(mode: ChannelMode): MockTransport | null {
  return mode === 'preview' ? mockTransport() : null;
}

export interface ChannelPreview {
  channel: ChatChannel;
  messages: string[];
}

/** What each channel switched to `preview` would carry for the inbox as it stands: the newest notices, then the newest digest. */
export async function previewOutbox(inbox: Inbox, channels: NoticePrefs['channels'], zone: string): Promise<ChannelPreview[]> {
  const out: ChannelPreview[] = [];
  for (const channel of CHAT_CHANNELS) {
    const transport = transportFor(channels[channel]);
    if (!transport) continue;
    const texts = [
      ...inbox.instant.slice(0, PREVIEW_INSTANT).map((row) => renderNotice(channel, row)),
      ...inbox.digests.slice(0, PREVIEW_DIGESTS).flatMap((group) => renderDigest(channel, group, zone)),
    ];
    for (const text of texts) await transport.send({ channel, text });
    out.push({ channel, messages: transport.sent.map((m) => m.text) });
  }
  return out;
}
