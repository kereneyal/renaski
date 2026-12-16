/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { t } from '../../i18n/t';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { displayZone } from '../display-zone';
import { jobHref } from '../job-tabs';
import { getNoticePrefs } from '../../settings';
import { channelsFromForm, inboxView, prefsFromForm } from '../../notifications/model';
import { previewOutbox } from '../../notifications/channels';
import { deleteNotice, listNotices, markAllRead, markRead, openNotice, saveNoticePrefs } from '../../notifications/store';
import { NotificationsPage } from '../pages/notifications';

// ADR 1026: the local inbox. It reads notices, marks them read and keeps the
// person's preferences; it never sends anything anywhere.
export const notificationsRoute = new Hono();

notificationsRoute.get('/notifications', async (c) => {
  const now = new Date();
  const [rows, prefs] = await Promise.all([listNotices(), getNoticePrefs()]);
  const inbox = inboxView(rows, now);
  const zone = displayZone();
  return c.html(
    <NotificationsPage inbox={inbox} prefs={prefs} outbox={await previewOutbox(inbox, prefs.channels, zone)} zone={zone} flash={parseFlashCookie(c.req.header('cookie'))} />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

/** Opening a notice reads it, then goes where it points: its job, else Today for a follow-up. */
notificationsRoute.post('/notifications/:id/open', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const notice = await openNotice(id);
  if (!notice) return c.text(t('http.notFound'), 404);
  const to = notice.jobId !== null ? jobHref(notice.jobId, notice.kind === 'pack' ? 'pack' : 'posting') : '/today';
  return c.redirect(to, 303);
});

notificationsRoute.post('/notifications/:id/read', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  await markRead(id);
  return c.redirect('/notifications', 303);
});

notificationsRoute.post('/notifications/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  await deleteNotice(id);
  return flashRedirect('/notifications', 'ok', t('notices.deleted'));
});

notificationsRoute.post('/notifications/read-all', async (c) => {
  const count = await markAllRead();
  return flashRedirect('/notifications', 'ok', t('notices.allRead', { n: count }));
});

notificationsRoute.post('/notifications/prefs', async (c) => {
  const prefs = prefsFromForm(await c.req.parseBody());
  if (!prefs) return flashRedirect('/notifications', 'err', t('notices.prefsInvalid'));
  const current = await getNoticePrefs();
  await saveNoticePrefs({ ...prefs, channels: current.channels });
  return flashRedirect('/notifications', 'ok', t('notices.prefsSaved'));
});

/** ADR 1028: the chat channels' flags. `preview` draws a message on this page; nothing is sent, and there is no other mode. */
notificationsRoute.post('/notifications/channels', async (c) => {
  const channels = channelsFromForm(await c.req.parseBody());
  if (!channels) return flashRedirect('/notifications', 'err', t('notices.prefsInvalid'));
  const current = await getNoticePrefs();
  await saveNoticePrefs({ ...current, channels });
  return flashRedirect('/notifications', 'ok', t('channels.saved'));
});
