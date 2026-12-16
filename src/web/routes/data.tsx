/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { prisma } from '../../db';
import { dumpDatabase, eraseDatabase } from '../../backup/database';
import { ACTIVITY_RETENTION_CHOICES, DISMISSED_RETENTION_CHOICES, confirmsErase, exportFile, exportFileName, retentionChoice } from '../../backup/lifecycle';
import { recordEvent } from '../../audit/store';
import { getRetention, setRetention } from '../../settings';
import { DataPage } from '../pages/data';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { t } from '../../i18n/t';

/*
 * Your data (ADR 1018): the readable export, how long things are kept, and
 * the full deletion. Every POST is the person's own act; the deletion asks
 * for the typed word.
 */

export const dataRoute = new Hono();

dataRoute.get('/settings/data', async (c) => {
  const [retention, events] = await Promise.all([getRetention(), prisma.event.count()]);
  return c.html(<DataPage retention={retention} events={events} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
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
