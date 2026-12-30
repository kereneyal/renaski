/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { prisma } from '../../db';
import os from 'node:os';
import { currentSchema, dumpDatabase, eraseDatabase } from '../../backup/database';
import { discardChosenBackup, freeBytesAt, keyIdOf, listBackupFiles, readBackupFile, saveChosenBackup, writeManualBackup } from '../../backup/files';
import { damagedRestoreFile, readPending, readResult } from '../../backup/restore-files';
import { MAX_RESTORE_FILE_BYTES, planRestore } from '../../backup/restore-plan';
import { readCarried, schemaBytes, stageRestore, type StageFailure } from '../../backup/restore-stage';
import { cancelPending, keepRestored, stageUndo } from '../../backup/restore-swap';
import { config } from '../../config';
import { APP_ROOT } from '../../app-root';
import { logger } from '../../logger';
import path from 'node:path';
import { existingBackupKey } from '../../backup/key';
import { BackupFormatError, keyFromRecoveryCode, recoveryCode } from '../../backup/format';
import { backupList, RECOVERY_REMINDER_DONE } from '../../backup/listing';
import { dataDirFor } from '../../local/data-dir';
import { localInstall } from '../../local/install';
import { ACTIVITY_RETENTION_CHOICES, DISMISSED_RETENTION_CHOICES, confirmsErase, exportFile, exportFileName, retentionChoice } from '../../backup/lifecycle';
import { recordEvent } from '../../audit/store';
import { getRetention, setRetention, skipWelcomeStep } from '../../settings';
import { DataPage, RecoveryCodePage, RestorePage, type BackupsView, type RestoreView } from '../pages/data';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { t } from '../../i18n/t';

/*
 * Your data (ADR 1018): the readable export, how long things are kept, and
 * the full deletion. Every POST is the person's own act; the deletion asks
 * for the typed word.
 */

export const dataRoute = new Hono();

const dataDir = () => dataDirFor(process.platform, process.env, os.homedir());

/** A key that cannot be read (damaged, or a store that refused) lists every file as "no key here", never fails the page. */
async function keyHere(): Promise<Buffer | null> {
  try {
    return await existingBackupKey();
  } catch {
    return null;
  }
}

async function loadBackups(): Promise<BackupsView> {
  // A server install (Docker) has no data folder of its own: its backups are `npm run backup`'s (ADR 1082).
  if (!localInstall()) return { local: false };
  const [key, schema] = await Promise.all([keyHere(), currentSchema(prisma)]);
  const dir = dataDir();
  return {
    local: true,
    entries: backupList(listBackupFiles(dir), { keyId: keyIdOf(key), schema }),
    folder: path.join(dir, 'backups'),
    restore: { pending: readPending(dir), result: readResult(dir), damaged: damagedRestoreFile(dir) },
  };
}

const MIGRATIONS = () => path.join(APP_ROOT, 'prisma', 'migrations');

/** What the restore page shows for one listed backup: what it is, whether this version can restore it, and the space. */
async function restoreView(id: unknown): Promise<RestoreView | null> {
  const dir = dataDir();
  const file = readBackupFile(dir, id);
  if (!file) return null;
  const key = await keyHere();
  const [entry] = backupList([file.facts], { keyId: keyIdOf(key), schema: await currentSchema(prisma) });
  if (!entry) return null;
  const route = file.facts.header ? planRestore(file.facts.header, readCarried(MIGRATIONS())) : null;
  return {
    id: entry.id,
    entry,
    route,
    tooLarge: file.bytes === null,
    liveBytes: await schemaBytes(prisma, 'public'),
    freeBytes: freeBytesAt(dir),
    pending: readPending(dir) !== null,
  };
}

/** The recovery code page is never stored by a browser or a proxy, and never framed. */
const SECRET_HEADERS = { 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } as const;

dataRoute.get('/settings/data', async (c) => {
  const [retention, events, backups] = await Promise.all([getRetention(), prisma.event.count(), loadBackups()]);
  return c.html(<DataPage retention={retention} events={events} backups={backups} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

dataRoute.post('/settings/data/backup', async (c) => {
  if (!localInstall()) return flashRedirect('/settings/data#backups', 'err', t('data.backup.server'));
  const made = await writeManualBackup(prisma, dataDir(), new Date());
  await recordEvent({ actor: 'user', action: 'backup.created', details: { tables: made.tables, rows: made.rows, via: 'dashboard' } });
  return flashRedirect('/settings/data#backups', 'ok', made.keyCreated ? t('data.flash.backupFirst', { n: made.rows }) : t('data.flash.backupMade', { n: made.rows }));
});

// Two presses (ADR 1082): `confirm` says what the code gives, `show` shows it. Never a GET, never a redirect
// that carries it, and the activity log records that it was shown, never the code.
dataRoute.post('/settings/data/backup/code', async (c) => {
  const form = await c.req.parseBody();
  if (!localInstall()) return flashRedirect('/settings/data#backups', 'err', t('data.backup.server'));
  if (form.step !== 'show') return c.html(<RecoveryCodePage step="confirm" />, 200, SECRET_HEADERS);
  const key = await existingBackupKey();
  if (!key) return c.html(<RecoveryCodePage step="none" />, 200, SECRET_HEADERS);
  await recordEvent({ actor: 'user', action: 'backup.code.shown', details: { via: 'dashboard' } });
  return c.html(<RecoveryCodePage step="show" code={recoveryCode(key)} />, 200, SECRET_HEADERS);
});

// A restore (ADR 1082). The page reads one listed backup's header and spends nothing; the POST stages the restore
// into a schema of its own and writes it down for the next start, which makes the switch with nothing else running.
// The recovery code is only ever in the POST's body: never echoed back, logged or recorded.
dataRoute.get('/settings/data/restore', async (c) => {
  if (!localInstall()) return flashRedirect('/settings/data#backups', 'err', t('data.backup.server'));
  const view = await restoreView(c.req.query('backup'));
  if (!view) return flashRedirect('/settings/data#backups', 'err', t('data.restore.notFound'));
  return c.html(<RestorePage view={view} />, 200, SECRET_HEADERS);
});

dataRoute.post('/settings/data/restore', async (c) => {
  if (!localInstall()) return flashRedirect('/settings/data#backups', 'err', t('data.backup.server'));
  const form = await c.req.parseBody();
  const view = await restoreView(form.backup);
  if (!view) return flashRedirect('/settings/data#backups', 'err', t('data.restore.notFound'));
  const again = (failure: StageFailure | { code: 'codeFormat' } | { code: 'noKey' } | { code: 'unconfirmed' }) =>
    c.html(<RestorePage view={view} failure={failure} />, 422, SECRET_HEADERS);
  if (form.confirm !== 'yes') return again({ code: 'unconfirmed' });
  const typed = typeof form.code === 'string' ? form.code.trim() : '';
  let key: Buffer | null;
  if (typed) {
    try {
      key = keyFromRecoveryCode(typed);
    } catch (err) {
      if (err instanceof BackupFormatError) return again({ code: 'codeFormat' });
      throw err;
    }
  } else key = await keyHere();
  if (!key) return again({ code: 'noKey' });
  const file = readBackupFile(dataDir(), form.backup);
  if (!file) return flashRedirect('/settings/data#backups', 'err', t('data.restore.notFound'));
  if (!file.bytes) return again({ code: 'too-large', limitBytes: MAX_RESTORE_FILE_BYTES });
  const dir = dataDir();
  const bytes = file.bytes;
  const result = await stageRestore(bytes, key, { databaseUrl: config.DATABASE_URL, migrationsDir: MIGRATIONS(), dataDir: dir, freeBytes: () => freeBytesAt(dir) });
  if (!result.ok) {
    // The reason without the code or any row: a step and a message from our own code or the database.
    logger.warn({ code: result.failure.code, step: result.failure.code === 'failed' ? result.failure.step : undefined, detail: result.failure.code === 'failed' ? result.failure.message.slice(0, 300) : undefined }, 'backup: a restore could not be prepared; nothing was changed');
    return again(result.failure);
  }
  await recordEvent({ actor: 'user', action: 'backup.restore.staged', details: { rows: result.rows, kind: result.route.kind, evidence: result.route.evidence, forward: result.route.forward.length, via: 'dashboard' } });
  return flashRedirect('/settings/data#backups', 'ok', t('data.restore.flash.staged'));
});

const BODY_SLACK_BYTES = 64 * 1024;

// A backup chosen in the page (ADR 1082): kept in `backups/` only when its clear header reads as a backup and the
// disk holds it, then sent to the restore page, so it goes through every check a listed one does. Its rows and
// the key are checked there, before anything changes.
dataRoute.post(
  '/settings/data/restore/file',
  bodyLimit({
    maxSize: MAX_RESTORE_FILE_BYTES + BODY_SLACK_BYTES,
    onError: () => flashRedirect('/settings/data#backups', 'err', t('data.restore.file.tooLarge', { mb: MAX_RESTORE_FILE_BYTES / 1024 / 1024 })),
  }),
  async (c) => {
    if (!localInstall()) return flashRedirect('/settings/data#backups', 'err', t('data.backup.server'));
    const form = await c.req.parseBody();
    const file = form.file;
    if (!(file instanceof File) || file.size === 0) return flashRedirect('/settings/data#backups', 'err', t('data.restore.file.none'));
    if (file.size > MAX_RESTORE_FILE_BYTES) return flashRedirect('/settings/data#backups', 'err', t('data.restore.file.tooLarge', { mb: MAX_RESTORE_FILE_BYTES / 1024 / 1024 }));
    const saved = saveChosenBackup(dataDir(), Buffer.from(await file.arrayBuffer()), new Date());
    if ('refused' in saved) return flashRedirect('/settings/data#backups', 'err', saved.refused === 'disk' ? t('data.restore.file.disk') : t('data.restore.file.notBackup'));
    return c.redirect(`/settings/data/restore?backup=${encodeURIComponent(saved.id)}`, 303);
  },
);

dataRoute.post('/settings/data/restore/discard', async (c) => {
  const form = await c.req.parseBody();
  const removed = discardChosenBackup(dataDir(), form.backup);
  return flashRedirect('/settings/data#backups', removed ? 'ok' : 'err', removed ? t('data.restore.flash.discarded') : t('data.restore.notFound'));
});

dataRoute.post('/settings/data/restore/cancel', async () => {
  const cancelled = await cancelPending(config.DATABASE_URL, dataDir());
  if (cancelled) await recordEvent({ actor: 'user', action: 'backup.restore.cancelled', details: { kind: cancelled.kind, via: 'dashboard' } });
  return flashRedirect('/settings/data#backups', 'ok', t('data.restore.flash.cancelled'));
});

dataRoute.post('/settings/data/restore/keep', async () => {
  const kept = await keepRestored(config.DATABASE_URL, dataDir());
  if (kept) await recordEvent({ actor: 'user', action: 'backup.restore.kept', details: { via: 'dashboard' } });
  return flashRedirect('/settings/data#backups', 'ok', t('data.restore.flash.kept'));
});

dataRoute.post('/settings/data/restore/undo', async () => {
  const carried = readCarried(MIGRATIONS());
  const staged = stageUndo(dataDir(), carried.at(-1)!.name);
  if (!staged) return flashRedirect('/settings/data#backups', 'err', t('data.restore.flash.noUndo'));
  await recordEvent({ actor: 'user', action: 'backup.restore.undone', details: { via: 'dashboard' } });
  return flashRedirect('/settings/data#backups', 'ok', t('data.restore.flash.undoStaged'));
});

dataRoute.post('/settings/data/backup/reminder/done', async () => {
  await skipWelcomeStep(RECOVERY_REMINDER_DONE);
  return flashRedirect('/settings/data#backups', 'ok', t('data.flash.codeKept'));
});

dataRoute.get('/settings/data/export.json', async (c) => {
  const now = new Date();
  const body = exportFile(await dumpDatabase(prisma), now);
  await recordEvent({ actor: 'user', action: 'data.exported', details: { tables: body.tables.length, via: 'dashboard' } });
  return c.body(JSON.stringify(body), 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${exportFileName(now)}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
});

dataRoute.post('/settings/data/retention', async (c) => {
  const form = await c.req.parseBody();
  const activityDays = retentionChoice(form.activityDays, ACTIVITY_RETENTION_CHOICES);
  const dismissedDays = retentionChoice(form.dismissedDays, DISMISSED_RETENTION_CHOICES);
  if (activityDays === undefined || dismissedDays === undefined || dismissedDays === null) return flashRedirect('/settings/data', 'err', t('data.flash.retentionInvalid'));
  await setRetention({ activityDays, dismissedDays });
  await recordEvent({ actor: 'user', action: 'retention.changed', entityType: 'settings', details: { activityDays, dismissedDays } });
  return flashRedirect('/settings/data', 'ok', t('data.flash.retentionSaved'));
});

dataRoute.post('/settings/data/erase', async (c) => {
  const form = await c.req.parseBody();
  if (!confirmsErase(form.confirm)) return flashRedirect('/settings/data#erase', 'err', t('data.flash.eraseWord'));
  const rows = await eraseDatabase(prisma);
  // The one row the empty database holds: that it was emptied, and by whom.
  await recordEvent({ actor: 'user', action: 'data.erased', details: { rows, via: 'dashboard' } });
  return flashRedirect('/', 'ok', t('data.flash.erased', { n: rows }));
});
