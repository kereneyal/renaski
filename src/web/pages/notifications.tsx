/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, Checkbox, Empty, Field, Flash, Hint, Input, PageHeader, Select } from '../ui';
import type { FlashMessage } from '../flash';
import type { Tone } from '../format';
import { CHANNEL_MODES, CHAT_CHANNELS, NOTICE_KINDS, NOTICE_MODES, hourLabel, type ChannelMode, type ChatChannel, type DigestGroup, type Inbox, type NoticeKind, type NoticeMode, type NoticePrefs, type NoticeRow } from '../../notifications/model';
import type { MessageKey } from '../../i18n/catalog';
import { formatDateTime } from '../../i18n/format';
import { t } from '../../i18n/t';
import { dayLabel } from './today';
import type { ChannelPreview } from '../../notifications/channels';

const KIND_LABEL: Record<NoticeKind, MessageKey> = {
  match: 'notices.kind.match',
  pack: 'notices.kind.pack',
  'follow-up': 'notices.kind.followUp',
};

const KIND_TONE: Record<NoticeKind, Tone> = { match: 'info', pack: 'ok', 'follow-up': 'warn' };

const MODE_LABEL: Record<NoticeMode, MessageKey> = {
  instant: 'notices.mode.instant',
  digest: 'notices.mode.digest',
  off: 'notices.mode.off',
};

const CHANNEL_LABEL: Record<ChatChannel, MessageKey> = { telegram: 'channels.telegram', whatsapp: 'channels.whatsapp' };
const CHANNEL_MODE_LABEL: Record<ChannelMode, MessageKey> = { off: 'channels.mode.off', preview: 'channels.mode.preview' };

const HOURS = Array.from({ length: 24 }, (_, h) => h);

function when(at: Date, zone: string): string {
  return formatDateTime(at, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function detail(row: NoticeRow): string | null {
  if (row.kind === 'match' && row.fit !== null) return t('notices.fit', { n: row.fit });
  if (row.kind === 'pack') return t('notices.packReady');
  if (row.kind === 'follow-up' && row.dueOn) return t('notices.dueOn', { day: dayLabel(row.dueOn) });
  return null;
}

const NoticeItem: FC<{ row: NoticeRow; zone: string }> = ({ row, zone }) => {
  const line = detail(row);
  return (
    <li class={`flex flex-wrap items-center justify-between gap-2 py-2 ${row.readAt === null ? '' : 'opacity-70'}`}>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <Badge tone={KIND_TONE[row.kind]}>{t(KIND_LABEL[row.kind])}</Badge>
          {row.readAt === null && <span class="text-meta font-medium text-accent">{t('notices.unread')}</span>}
        </div>
        {/* A posting's or a task's own title: data. */}
        <div class="mt-1 break-words text-sm text-ink" translate="no">
          {row.title}
        </div>
        <div class="text-meta text-ink-muted">
          {row.company !== null && <span translate="no">{row.company}</span>}
          {row.company !== null && line !== null && ' · '}
          {line}
          {' · '}
          {when(row.deliverAfter, zone)}
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <ActionForm action={`/notifications/${row.id}/open`}>
          <Button type="submit" size="sm">
            {t('notices.open')}
          </Button>
        </ActionForm>
        {row.readAt === null && (
          <ActionForm action={`/notifications/${row.id}/read`}>
            <Button type="submit" size="sm" variant="secondary">
              {t('notices.markRead')}
            </Button>
          </ActionForm>
        )}
        <ActionForm action={`/notifications/${row.id}/delete`}>
          <Button type="submit" size="sm" variant="ghost">
            {t('notices.delete')}
          </Button>
        </ActionForm>
      </div>
    </li>
  );
};

const DigestCard: FC<{ group: DigestGroup; zone: string }> = ({ group, zone }) => (
  <Card>
    <CardHeader
      title={t('notices.digestAt', { when: when(group.at, zone) })}
      info={t('notices.digestCounts', { matches: group.counts.match, packs: group.counts.pack, followUps: group.counts['follow-up'] })}
    />
    <ul class="divide-y divide-line">
      {group.notices.map((row) => (
        <NoticeItem row={row} zone={zone} />
      ))}
    </ul>
  </Card>
);

const PrefsCard: FC<{ prefs: NoticePrefs }> = ({ prefs }) => (
  <Card>
    <CardHeader title={t('notices.prefs')} info={t('notices.prefsInfo')} />
    <form method="post" action="/notifications/prefs" class="space-y-4">
      <div class="grid gap-3 sm:grid-cols-3">
        {NOTICE_KINDS.map((kind) => (
          <Field label={t(KIND_LABEL[kind])}>
            <Select name={`mode.${kind}`}>
              {NOTICE_MODES.map((mode) => (
                <option value={mode} selected={prefs.modes[kind] === mode}>
                  {t(MODE_LABEL[mode])}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <Field label={t('notices.minFit')} hint={t('notices.minFitHint')}>
        <Input type="number" name="minFit" min="0" max="100" value={prefs.minFit === null ? '' : String(prefs.minFit)} />
      </Field>
      <fieldset class="space-y-2">
        <legend class="text-label text-ink">{t('notices.quiet')}</legend>
        <Checkbox name="quiet" checked={prefs.quiet.enabled}>
          {t('notices.quietOn')}
        </Checkbox>
        <div class="flex flex-wrap items-end gap-3">
          <Field label={t('notices.quietFrom')}>
            <Select name="quietFrom">
              {HOURS.map((h) => (
                <option value={String(h)} selected={prefs.quiet.from === h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('notices.quietTo')}>
            <Select name="quietTo">
              {HOURS.map((h) => (
                <option value={String(h)} selected={prefs.quiet.to === h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </fieldset>
      <Field label={t('notices.digestHour')} hint={t('notices.digestHourHint')}>
        <Select name="digestHour">
          {HOURS.map((h) => (
            <option value={String(h)} selected={prefs.digestHour === h}>
              {hourLabel(h)}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit">{t('notices.save')}</Button>
    </form>
  </Card>
);

/** ADR 1028: the chat channels' flags, and what a channel on `preview` would carry. Nothing is sent from here. */
const ChannelsCard: FC<{ prefs: NoticePrefs; outbox: ChannelPreview[] }> = ({ prefs, outbox }) => (
  <Card>
    <CardHeader title={t('channels.title')} info={t('channels.info')} />
    <form method="post" action="/notifications/channels" class="space-y-4">
      <div class="grid gap-3 sm:grid-cols-2">
        {CHAT_CHANNELS.map((channel) => (
          <Field label={t(CHANNEL_LABEL[channel])}>
            <Select name={`channel.${channel}`}>
              {CHANNEL_MODES.map((mode) => (
                <option value={mode} selected={prefs.channels[channel] === mode}>
                  {t(CHANNEL_MODE_LABEL[mode])}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <Hint>{t('channels.nothingSent')}</Hint>
      <Button type="submit">{t('channels.save')}</Button>
    </form>
    {outbox.map((preview) => (
      <div class="mt-4 space-y-2">
        <h3 class="text-label text-ink">{t('channels.previewOf', { channel: t(CHANNEL_LABEL[preview.channel]) })}</h3>
        {preview.messages.length === 0 ? (
          <Hint>{t('channels.previewEmpty')}</Hint>
        ) : (
          preview.messages.map((text) => (
            // The message as the channel would receive it, escapes and all: data, never translated.
            <pre class="whitespace-pre-wrap break-words rounded-md border border-line p-3 font-sans text-meta text-ink" translate="no" dir="auto">
              {text}
            </pre>
          ))
        )}
      </div>
    ))}
  </Card>
);

/** The local inbox (ADR 1026): notices shown now, the digests, what is waiting, and the preferences. */
export const NotificationsPage: FC<{ inbox: Inbox; prefs: NoticePrefs; outbox: ChannelPreview[]; zone: string; flash: FlashMessage | null }> = ({ inbox, prefs, outbox, zone, flash }) => (
  <Layout title={t('notices.title')} active="notifications">
    <PageHeader title={t('notices.title')} meta={t('notices.unreadCount', { n: inbox.unread })}>
      {t('notices.intro')}
    </PageHeader>
    <Flash flash={flash} />
    <div class="space-y-4">
      {inbox.waiting > 0 && inbox.nextAt !== null && <Hint>{t('notices.waiting', { n: inbox.waiting, when: when(inbox.nextAt, zone) })}</Hint>}
      <Card>
        <CardHeader
          title={t('notices.latest')}
          action={
            inbox.unread > 0 ? (
              <ActionForm action="/notifications/read-all">
                <Button type="submit" size="sm" variant="secondary">
                  {t('notices.readAll')}
                </Button>
              </ActionForm>
            ) : undefined
          }
        />
        {inbox.instant.length === 0 ? (
          <Empty title={t('notices.empty')} bare>
            {t('notices.emptyWhy')}
          </Empty>
        ) : (
          <ul class="divide-y divide-line">
            {inbox.instant.map((row) => (
              <NoticeItem row={row} zone={zone} />
            ))}
          </ul>
        )}
      </Card>
      {inbox.digests.map((group) => (
        <DigestCard group={group} zone={zone} />
      ))}
      <PrefsCard prefs={prefs} />
      <ChannelsCard prefs={prefs} outbox={outbox} />
      <Hint>{t('notices.localOnly')}</Hint>
    </div>
  </Layout>
);
