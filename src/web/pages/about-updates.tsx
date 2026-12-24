/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { AboutView } from '../about-updates';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { formatDate } from '../format';
import { safeHref } from '../format';
import { ActionForm, Badge, Button, Field, Hint, More, Select, ToggleRow, When } from '../ui';
import { CHECK_INTERVALS, type Condition } from '../../update-status';
import type { Tone } from '../format';

/*
 * Settings → About & Updates (the version & update MVP): which build runs,
 * what the last check saw, and what — if anything — the person should do.
 * Every condition is a word with an icon-free mark, never a colour alone; a
 * commit is shown short and as code; nothing here installs, pulls or builds.
 */

const CONDITION_TONE: Record<Condition, Tone> = {
  up_to_date: 'ok',
  update_available: 'info',
  rebuild_required: 'warn',
  restart_required: 'warn',
  migration_pending: 'warn',
  local_changes: 'neutral',
  diverged: 'danger',
  check_failed: 'danger',
  offline: 'neutral',
  unknown: 'neutral',
};

const short = (sha: string | null): string | null => (sha ? sha.slice(0, 7) : null);

const Unknown: FC = () => <span class="text-ink-muted">{t('about.unknown')}</span>;

const Code: FC<{ value: string | null }> = ({ value }) =>
  value ? (
    <code translate="no" dir="ltr" class="font-mono text-meta">
      {value}
    </code>
  ) : (
    <Unknown />
  );

const Row: FC<{ label: string; children: unknown }> = ({ label, children }) => (
  <div class="min-w-0">
    <dt class="text-meta text-ink-muted">{label}</dt>
    <dd class="mt-0.5 text-sm text-ink [overflow-wrap:anywhere]">{children as never}</dd>
  </div>
);

function databaseWords(view: AboutView): string | null {
  const m = view.migrations;
  if (!m) return null;
  switch (m.kind) {
    case 'current':
      return t('about.db.current');
    case 'fresh':
      return t('about.db.fresh');
    case 'upgrade':
      return t('about.db.upgrade', { n: m.pending.length });
    case 'newer':
      return t('about.db.newer');
    case 'interrupted':
      return t('about.db.interrupted');
  }
}

/** What to do about one condition, in one sentence. */
function adviceFor(c: Condition, view: AboutView): string {
  if (c === 'update_available') return t(view.channel === 'development' ? 'about.do.update_available.dev' : view.installed || view.kind === 'desktop' ? 'about.do.update_available.desktop' : 'about.do.update_available.stable');
  if (c === 'migration_pending' && view.migrations?.kind === 'interrupted') return t('about.do.migration_interrupted');
  return t(`about.do.${c}` as MessageKey);
}

export const AboutUpdates: FC<{ view: AboutView }> = ({ view }) => {
  const last = view.state.last;
  const dev = view.channel === 'development';
  const builtAt = view.running.builtAt ? new Date(view.running.builtAt) : null;
  const checkedAt = last ? new Date(last.checkedAt) : null;
  const releaseLink = safeHref(last?.releaseUrl ?? view.releasesPage ?? undefined);
  const notes = !dev && last?.notes ? last.notes : null;
  return (
    <div class="space-y-5">
      <div>
        <h3 class="text-label text-ink">{t('about.status')}</h3>
        <ul class="mt-2 space-y-2">
          {view.status.conditions.map((c) => (
            <li class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <Badge tone={CONDITION_TONE[c]}>{t(`about.cond.${c}` as MessageKey)}</Badge>
              <span class="text-sm text-ink-muted">{adviceFor(c, view)}</span>
            </li>
          ))}
        </ul>
        {view.status.lastKnownUpToDate && <Hint class="mt-2">{t('about.lastKnown')}</Hint>}
      </div>

      <dl class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Row label={t('about.version')}>
          <span translate="no" dir="ltr">
            v{view.version}
          </span>
        </Row>
        <Row label={t('about.build')}>
          <Code value={short(view.running.commit)} />
          {view.running.dirty && <span class="text-ink-muted"> · {t('about.builtDirty')}</span>}
        </Row>
        <Row label={t('about.builtAt')}>{builtAt ? formatDate(builtAt) : <Unknown />}</Row>
        <Row label={t('about.install')}>{t(`about.kind.${view.kind}` as MessageKey)}</Row>
        <Row label={t('about.channel')}>{t(`about.channel.${view.channel}` as MessageKey)}</Row>
        <Row label={t('about.platform')}>
          <span translate="no" dir="ltr">
            {view.platform} · {view.arch}
          </span>
        </Row>
        <Row label={t('about.database')}>{databaseWords(view) ?? <Unknown />}</Row>
        <Row label={t('about.latest')}>
          {!last || last.outcome !== 'ok' ? (
            <Unknown />
          ) : dev ? (
            <Code value={short(last.remoteCommit)} />
          ) : last.latest ? (
            <span translate="no" dir="ltr">
              v{last.latest}
            </span>
          ) : (
            t('about.latest.none')
          )}
        </Row>
        <Row label={t('about.lastCheck')}>{checkedAt ? <When at={checkedAt} /> : t('about.lastCheck.never')}</Row>
      </dl>

      {dev && (
        <div>
          <h3 class="text-label text-ink">{t('about.dev.title')}</h3>
          <dl class="mt-2 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Row label={t('about.dev.local')}>
              <Code value={short(view.source?.head ?? null)} />
            </Row>
            <Row label={t('about.dev.remote')}>
              {last?.remoteCommit ? (
                <>
                  <Code value={short(last.remoteCommit)} />
                  {last.remote && (
                    <span class="text-ink-muted" translate="no" dir="ltr">
                      {' '}
                      · {last.remote}
                    </span>
                  )}
                </>
              ) : (
                <Unknown />
              )}
            </Row>
            <Row label={t('about.dev.counts')}>
              {last?.outcome === 'ok' && last.baseCommit === view.source?.head && last.behind !== null && last.ahead !== null
                ? t('about.dev.countsValue', { behind: last.behind, ahead: last.ahead })
                : last?.outcome === 'ok' && last.remoteCommit
                  ? t('about.dev.countsUnknown')
                  : <Unknown />}
            </Row>
            <Row label={t('about.dev.changes')}>
              {view.source?.dirty === null || view.source === null ? <Unknown /> : view.source.dirty ? t('about.dev.dirty') : t('about.dev.clean')}
            </Row>
            <Row label={t('about.dev.rebuild')}>
              {view.status.conditions.includes('rebuild_required')
                ? t('about.dev.rebuildYes')
                : view.status.conditions.includes('restart_required')
                  ? t('about.dev.restartYes')
                  : view.source?.head && view.built.commit
                    ? t('about.dev.neither')
                    : <Unknown />}
            </Row>
          </dl>
          {last && last.changes.length > 0 && last.baseCommit === view.source?.head && (
            <More class="mt-3" summary={t('about.dev.merged', { n: last.changes.length })}>
              <ul class="list-disc space-y-1 ps-5" lang="en" translate="no">
                {last.changes.map((line) => (
                  <li>{line}</li>
                ))}
              </ul>
            </More>
          )}
        </div>
      )}

      {notes && (
        <More summary={t('about.notes')}>
          <p class="whitespace-pre-wrap text-sm text-ink" lang="en" translate="no">
            {notes}
          </p>
        </More>
      )}

      <div class="flex flex-wrap items-center gap-3">
        <ActionForm action="/settings/update-check-now">
          <Button variant="secondary">{t('about.checkNow')}</Button>
        </ActionForm>
        {releaseLink && (
          <a href={releaseLink} rel="noopener noreferrer" target="_blank" class="text-sm font-medium text-link hover:text-link-hover">
            {t('about.releasePage')}
          </a>
        )}
      </div>

      <ToggleRow
        label={t('about.auto')}
        enabled={view.autoEnabled}
        action="/settings/update-check-toggle"
        more={t(dev ? 'about.autoMore.dev' : 'about.autoMore.stable')}
      >
        {t('about.autoDesc')}
      </ToggleRow>
      {view.autoEnabled && (
        <form method="post" action="/settings/update-interval" class="flex flex-wrap items-end gap-3">
          <Field label={t('settings.howOften')} class="w-44">
            <Select name="intervalHours">
              {CHECK_INTERVALS.map((h) => (
                <option value={String(h)} selected={h === view.state.intervalHours}>
                  {t(`about.interval.${h}` as MessageKey)}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary">{t('about.intervalSave')}</Button>
        </form>
      )}
    </div>
  );
};
