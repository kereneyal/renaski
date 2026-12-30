/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, ConfirmAction, Field, Flash, Hint, Input, Notice, PageHeader, SectionTitle, Select, When } from '../ui';
import type { FlashMessage } from '../flash';
import { formatNumber } from '../../i18n/format';
import { ACTIVITY_RETENTION_CHOICES, DISMISSED_RETENTION_CHOICES, ERASE_WORD } from '../../backup/lifecycle';
import { t } from '../../i18n/t';
import type { BackupEntry } from '../../backup/listing';
import { MAX_RESTORE_FILE_BYTES, MAX_RESTORE_TEXT_BYTES, type PendingSwap, type RestoreRefusal, type RestoreRoute, type SwapResult } from '../../backup/restore-plan';

const MAX_FILE_MB = MAX_RESTORE_FILE_BYTES / 1024 / 1024;
const MAX_TEXT_MB = MAX_RESTORE_TEXT_BYTES / 1024 / 1024;
const tooLargeText = () => t('data.restore.fail.tooLarge', { fileMb: MAX_FILE_MB, textMb: MAX_TEXT_MB });
import type { StageFailure } from '../../backup/restore-stage';

/*
 * Your data (ADR 1018, spec §9.4): take everything with you, choose how
 * long the activity log and dismissed postings stay, delete everything.
 */

/** What the backups card shows: the list on a local install, else only how to back up a server install. */
export type BackupsView =
  | { local: true; entries: BackupEntry[]; folder: string; restore: { pending: PendingSwap | null; result: SwapResult | null; damaged: boolean } }
  | { local: false };

/** One listed backup on the restore page: what it is, the route or why there is none, the measured space. */
export interface RestoreView {
  id: string;
  entry: BackupEntry;
  route: RestoreRoute | RestoreRefusal | null;
  /** Larger than the page restores (ADR 1082): only its header was read. */
  tooLarge: boolean;
  liveBytes: number;
  freeBytes: number | null;
  pending: boolean;
}

/** A size as the person reads it: megabytes, one decimal, never 0 for something that is there. */
const mb = (bytes: number) => formatNumber(bytes <= 0 ? 0 : Math.max(0.1, Math.round(bytes / 100_000) / 10), { maximumFractionDigits: 1 });

const KIND_KEY = {
  daily: 'data.backup.kind.daily',
  'pre-upgrade': 'data.backup.kind.preUpgrade',
  'pre-restore': 'data.backup.kind.preRestore',
  manual: 'data.backup.kind.manual',
  chosen: 'data.backup.kind.chosen',
} as const;

const BackupRow: FC<{ entry: BackupEntry; restorable: boolean }> = ({ entry, restorable }) => (
  <li class="flex flex-wrap items-baseline justify-between gap-2 py-2 text-note">
    <span class="text-ink">
      {t(KIND_KEY[entry.kind])} · <When at={entry.createdAt} />
    </span>
    <span class="flex flex-wrap items-baseline gap-3 text-ink-muted">
      <span>
      {entry.problem
        ? t('data.backup.unreadable')
        : [
            t('data.backup.rows', { n: entry.rows ?? 0 }),
            entry.key === 'another-key' ? t('data.backup.otherKey') : null,
            entry.sameSchema === false ? t('data.backup.otherVersion') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
      </span>
      {restorable && !entry.problem && (
        <Button href={`/settings/data/restore?backup=${encodeURIComponent(entry.id)}`} variant="secondary" size="sm" ariaLabel={t('data.restore.rowLabel')}>
          {t('data.restore.button')}
        </Button>
      )}
    </span>
  </li>
);

/** A restore waiting for the next start, or the last one done and waiting for the person's choice (ADR 1082). */
const RestoreStatus: FC<{ restore: Extract<BackupsView, { local: true }>['restore'] }> = ({ restore }) => (
  <>
    {restore.damaged && (
      <Notice tone="danger" class="mt-3" role="status">
        {t('data.restore.damagedFile')}
      </Notice>
    )}
    {restore.pending && (
      <div class="mt-3">
        <Notice tone="warn" role="status">
          {restore.pending.kind === 'undo' ? t('data.restore.pendingUndo') : t('data.restore.pending', { when: restore.pending.backup.createdAt.slice(0, 10) })}
        </Notice>
        <form method="post" action="/settings/data/restore/cancel" class="mt-2">
          <Button variant="secondary" size="sm">
            {restore.pending.kind === 'undo' ? t('data.restore.cancelUndo') : t('data.restore.cancelPending')}
          </Button>
        </form>
      </div>
    )}
    {!restore.pending && restore.result && (
      <div class="mt-3">
        <Notice tone="ok" role="status">
          {restore.result.kind === 'undo' ? t('data.restore.resultUndo') : t('data.restore.result', { when: restore.result.backup.createdAt.slice(0, 10) })}
        </Notice>
        <div class="mt-2 flex flex-wrap gap-2">
          <ConfirmAction
            action="/settings/data/restore/keep"
            label={restore.result.kind === 'undo' ? t('data.restore.keepUndo') : t('data.restore.keep')}
            confirm={restore.result.kind === 'undo' ? t('data.restore.keepUndoConfirm') : t('data.restore.keepConfirm')}
            size="sm"
          />
          {restore.result.kind === 'restore' && (
            <form method="post" action="/settings/data/restore/undo">
              <Button variant="secondary" size="sm">
                {t('data.restore.undo')}
              </Button>
            </form>
          )}
        </div>
      </div>
    )}
  </>
);

/** The encrypted backups (ADR 1082): what is kept, one made now, and the recovery code behind a second press. */
const BackupsCard: FC<{ backups: BackupsView }> = ({ backups }) => (
  <Card class="mb-4" id="backups">
    <SectionTitle>{t('data.backup.title')}</SectionTitle>
    <p class="text-sm text-ink-muted">{t('data.backup.desc')}</p>
    {backups.local ? (
      <>
        {backups.entries.length > 0 ? (
          <ul class="mt-3 divide-y divide-line" aria-label={t('data.backup.listLabel')}>
            {backups.entries.map((entry) => (
              <BackupRow entry={entry} restorable={!backups.restore.pending} />
            ))}
          </ul>
        ) : (
          <Hint class="mt-3">{t('data.backup.none')}</Hint>
        )}
        <div class="mt-3 flex flex-wrap gap-2">
          <form method="post" action="/settings/data/backup">
            <Button>{t('data.backup.now')}</Button>
          </form>
          {backups.entries.length > 0 && (
            <form method="post" action="/settings/data/backup/code">
              <input type="hidden" name="step" value="confirm" />
              <Button variant="secondary">{t('data.backup.code.show')}</Button>
            </form>
          )}
        </div>
        <RestoreStatus restore={backups.restore} />
        {!backups.restore.pending && (
          <form method="post" action="/settings/data/restore/file" enctype="multipart/form-data" class="mt-4 grid gap-2">
            <Field label={t('data.restore.file.label')} hint={t('data.restore.file.hint', { mb: MAX_FILE_MB })}>
              <Input name="file" type="file" accept=".jcbk" required />
            </Field>
            <div>
              <Button variant="secondary">{t('data.restore.file.submit')}</Button>
            </div>
          </form>
        )}
        <p class="mt-3 text-note text-ink-muted" data-ui="hint">
          {t('data.restore.otherComputer')} <span translate="no" dir="ltr">{backups.folder}</span>
        </p>
        <p class="mt-1 text-note text-ink-muted" data-ui="hint">
          {t('data.restore.oldBackups')}
        </p>
      </>
    ) : (
      <Hint class="mt-3">{t('data.backup.server')}</Hint>
    )}
  </Card>
);

/**
 * The recovery code, in two steps (ADR 1082): the first press says what the
 * code gives and asks again; only the second shows it. The code is only ever
 * in this response: never in a URL, a flash, the activity log or a log line.
 */
export const RecoveryCodePage: FC<{ step: 'confirm' } | { step: 'show'; code: string } | { step: 'none' }> = (props) => (
  <Layout title={t('data.backup.code.title')} active="settings">
    <PageHeader title={t('data.backup.code.title')} back={{ href: '/settings/data#backups', label: t('data.title') }}>
      {t('data.backup.code.intro')}
    </PageHeader>
    <Card>
      <Notice tone="warn" role="status">
        {t('data.backup.code.warning')}
      </Notice>
      <ul class="mt-3 list-disc ps-5 text-sm text-ink-muted">
        <li>{t('data.backup.code.keepWhere')}</li>
        <li>{t('data.backup.code.neverShare')}</li>
        <li>{t('data.backup.code.lost')}</li>
      </ul>
      {props.step === 'confirm' && (
        <form method="post" action="/settings/data/backup/code" class="mt-4 flex flex-wrap gap-2">
          <input type="hidden" name="step" value="show" />
          <Button>{t('data.backup.code.reveal')}</Button>
          <Button href="/settings/data#backups" variant="secondary">
            {t('data.backup.code.cancel')}
          </Button>
        </form>
      )}
      {props.step === 'none' && <Hint class="mt-4">{t('data.backup.code.noKey')}</Hint>}
      {props.step === 'show' && (
        <>
          <label class="mt-4 block text-label text-ink" for="recovery-code">
            {t('data.backup.code.label')}
          </label>
          <textarea id="recovery-code" readonly rows={2} translate="no" autocomplete="off" spellcheck={false} class="mt-1 w-full rounded-md border border-line bg-surface p-2 font-mono text-sm text-ink" dir="ltr">
            {props.code}
          </textarea>
          <div class="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" data-copy-target="recovery-code">
              {t('data.backup.code.copy')}
            </Button>
            <form method="post" action="/settings/data/backup/reminder/done">
              <Button>{t('data.backup.code.kept')}</Button>
            </form>
            <Button href="/settings/data#backups" variant="secondary">
              {t('data.backup.code.hide')}
            </Button>
          </div>
          <p class="mt-3 text-note text-ink-muted" data-ui="hint">
            {t('data.backup.code.findAgain')}
          </p>
          <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />
        </>
      )}
    </Card>
  </Layout>
);

const REFUSAL_KEY = {
  newer: 'data.restore.refused.newer',
  'unknown-migration': 'data.restore.refused.unknownMigration',
  'unknown-history': 'data.restore.refused.unknownHistory',
  'history-differs': 'data.restore.refused.historyDiffers',
  checksum: 'data.restore.refused.historyDiffers',
  'empty-history': 'data.restore.refused.empty',
} as const;

type PageFailure = StageFailure | { code: 'codeFormat' } | { code: 'noKey' } | { code: 'unconfirmed' };

function failureText(failure: PageFailure): string {
  switch (failure.code) {
    case 'refused':
      return t(REFUSAL_KEY[failure.refusal.code]);
    case 'key':
      return t('data.restore.fail.key');
    case 'codeFormat':
      return t('data.restore.fail.codeFormat');
    case 'noKey':
      return t('data.restore.fail.noKey');
    case 'unconfirmed':
      return t('data.restore.fail.unconfirmed');
    case 'damaged':
      return t('data.restore.fail.damaged');
    case 'structure':
      return t('data.restore.fail.structure');
    case 'disk':
      return t('data.restore.fail.disk', { need: mb(failure.needBytes), free: mb(failure.freeBytes) });
    case 'pending':
      return t('data.restore.fail.pending');
    case 'failed':
      return t('data.restore.fail.failed');
    case 'too-large':
      return tooLargeText();
  }
}

/**
 * Restore one backup (ADR 1082): what it replaces, whether this version can
 * restore it and how, the space as measured, and the recovery code when the
 * key is not this computer's. The code field is never filled back in.
 */
export const RestorePage: FC<{ view: RestoreView; failure?: PageFailure }> = ({ view, failure }) => {
  const route = view.route;
  const refused = !route || 'code' in route;
  return (
    <Layout title={t('data.restore.title')} active="settings">
      <PageHeader title={t('data.restore.title')} back={{ href: '/settings/data#backups', label: t('data.title') }}>
        {t('data.restore.intro')}
      </PageHeader>
      <Card>
        <p class="text-sm text-ink">
          {t(KIND_KEY[view.entry.kind])} · <When at={view.entry.createdAt} /> · {t('data.backup.rows', { n: view.entry.rows ?? 0 })}
        </p>
        {failure && (
          <Notice tone="danger" class="mt-3" role="alert">
            {failureText(failure)}
          </Notice>
        )}
        {view.tooLarge && !failure ? (
          <Notice tone="danger" class="mt-3" role="status">
            {tooLargeText()}
          </Notice>
        ) : refused ? (
          <Notice tone="danger" class="mt-3" role="status">
            <strong>{t('data.restore.refused.title')}</strong> {route ? t(REFUSAL_KEY[route.code]) : t('data.restore.fail.damaged')}
          </Notice>
        ) : (
          <>
            <Notice tone="warn" class="mt-3">
              {t('data.restore.replaces')}
            </Notice>
            <ul class="mt-3 list-disc ps-5 text-sm text-ink-muted">
              <li>{route.kind === 'same' ? t('data.restore.same') : t('data.restore.forward', { n: route.forward.length })}</li>
              {route.evidence === 'released' && <li>{t('data.restore.evidenceReleased', { versions: route.releases.join(', ') })}</li>}
              <li>{t('data.restore.how')}</li>
              <li>
                {view.freeBytes === null
                  ? t('data.restore.spaceUnknown')
                  : t('data.restore.space', { free: mb(view.freeBytes), live: mb(view.liveBytes), file: mb(view.entry.size) })}
              </li>
            </ul>
            {view.pending ? (
              <Hint class="mt-4">{t('data.restore.fail.pending')}</Hint>
            ) : (
              <form method="post" action="/settings/data/restore" class="mt-4 grid gap-3" autocomplete="off">
                <input type="hidden" name="backup" value={view.id} />
                <Field
                  label={t('data.restore.codeLabel')}
                  hint={view.entry.key === 'this-computer' ? t('data.restore.codeHere') : view.entry.key === 'another-key' ? t('data.restore.codeOther') : t('data.restore.codeNone')}
                >
                  <Input name="code" type="password" autocomplete="off" spellcheck={false} dir="ltr" translate="no" required={view.entry.key !== 'this-computer'} />
                </Field>
                <label class="flex items-start gap-2 text-sm text-ink">
                  <input type="checkbox" name="confirm" value="yes" required class="mt-1" />
                  <span>{t('data.restore.confirm')}</span>
                </label>
                <div class="flex flex-wrap gap-2">
                  <Button>{t('data.restore.submit')}</Button>
                  <Button href="/settings/data#backups" variant="secondary">
                    {t('data.restore.cancel')}
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        {view.entry.kind === 'chosen' && (
          <form method="post" action="/settings/data/restore/discard" class="mt-4">
            <input type="hidden" name="backup" value={view.id} />
            <Button variant="secondary" size="sm">
              {t('data.restore.file.discard')}
            </Button>
            <Hint class="mt-1">{t('data.restore.file.discardHint')}</Hint>
          </form>
        )}
      </Card>
    </Layout>
  );
};

export const DataPage: FC<{ retention: { activityDays: number | null; dismissedDays: number }; events: number; backups: BackupsView; flash?: FlashMessage | null }> = ({ retention, events, backups, flash }) => (
  <Layout title={t('data.title')} active="settings">
    <PageHeader title={t('data.title')} back={{ href: '/settings?tab=general', label: t('nav.settings') }}>
      {t('data.intro')}
    </PageHeader>
    <Flash flash={flash} />

    <Card class="mb-4" id="export">
      <SectionTitle>{t('data.export.title')}</SectionTitle>
      <p class="text-sm text-ink-muted">{t('data.export.desc')}</p>
      <Notice tone="warn" class="mt-3">
        {t('data.export.clear')}
      </Notice>
      <div class="mt-3">
        <Button href="/settings/data/export.json" variant="secondary">
          {t('data.export.button')}
        </Button>
      </div>
      <p class="mt-3 text-note text-ink-muted" data-ui="hint">
        {t('data.export.backupHint')}
      </p>
    </Card>

    <BackupsCard backups={backups} />

    <Card class="mb-4" id="retention">
      <SectionTitle>{t('data.retention.title')}</SectionTitle>
      <form method="post" action="/settings/data/retention" class="grid gap-3 sm:grid-cols-2">
        <Field label={t('data.retention.activity')} hint={t('data.retention.activityHint', { n: formatNumber(events) })}>
          <Select name="activityDays">
            {ACTIVITY_RETENTION_CHOICES.map((d) => (
              <option value={d === null ? '' : String(d)} selected={retention.activityDays === d}>
                {d === null ? t('data.retention.forever') : t('data.retention.days', { n: d })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('data.retention.dismissed')} hint={t('data.retention.dismissedHint')}>
          <Select name="dismissedDays">
            {DISMISSED_RETENTION_CHOICES.map((d) => (
              <option value={String(d)} selected={retention.dismissedDays === d}>
                {t('data.retention.days', { n: d })}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <Button>{t('data.retention.save')}</Button>
        </div>
      </form>
    </Card>

    <Card id="erase">
      <SectionTitle>{t('data.erase.title')}</SectionTitle>
      <Notice tone="danger">{t('data.erase.desc')}</Notice>
      <p class="mt-3 text-note text-ink-muted" data-ui="hint">
        {t('data.erase.rest')}
      </p>
      <form method="post" action="/settings/data/erase" class="mt-3 flex flex-wrap items-end gap-3">
        <Field label={t('data.erase.type', { word: ERASE_WORD })}>
          <Input name="confirm" autocomplete="off" required />
        </Field>
        <Button variant="danger">{t('data.erase.button')}</Button>
      </form>
    </Card>
  </Layout>
);
