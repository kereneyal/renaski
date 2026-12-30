import { t } from '../i18n/t';

/*
 * The address the person opens the dashboard at, typed once on Settings →
 * Notifications, and the links a message carries into it (#487). An install
 * cannot know its own: it listens on 127.0.0.1:4747 by default and may sit
 * behind a proxy, so with no address a message carries no such link. Pure.
 */

type DashboardUrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/** A scheme and its `//`: "192.168.1.20:4747" has none, and "localhost:4747" would read as a scheme of its own. */
const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/**
 * The address as typed, made one a link can start with: http(s), with its
 * path (a proxy may serve the dashboard under one) and without a trailing
 * slash, a query or a fragment. An address typed without its scheme gets the
 * `http://` a browser would put there (#549). A user name or password is
 * refused: the link goes into a chat, and the dashboard asks for them itself.
 */
export function checkDashboardUrl(input: string): DashboardUrlCheck {
  const typed = input.trim();
  let url: URL;
  try {
    url = new URL(SCHEME.test(typed) ? typed : `http://${typed}`);
  } catch {
    return { ok: false, reason: t('engine.url.notAddress') };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: t('engine.url.scheme') };
  if (url.username || url.password) return { ok: false, reason: t('settings.dashboardUrl.noCredentials') };
  return { ok: true, url: `${url.origin}${url.pathname.replace(/\/+$/, '')}` };
}

/**
 * Whether an address names only the computer it is opened on: localhost, a
 * `.localhost` name, 127.0.0.0/8, ::1 or 0.0.0.0. Such a link opens nothing on
 * the phone a message is usually read on (2026-12-29: the live channel carried
 * http://127.0.0.1:4747/jobs/339), so a message never carries one.
 */
export function isLoopbackAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === '[::1]' ||
    host === '0.0.0.0'
  );
}

/**
 * A page of the dashboard ("/jobs/12?tab=pack") as a link a message can carry,
 * or null with no address set. The stored address is checked again: a row is
 * a row, and a hand-edited one must not put a credential or a script in a chat.
 * A loopback address is no address for a message: the caller then falls back
 * to the posting's own link, which opens anywhere.
 */
export function dashboardLink(address: string | null, path: string): string | null {
  const checked = address ? checkDashboardUrl(address) : null;
  if (!checked?.ok || isLoopbackAddress(checked.url)) return null;
  return `${checked.url}${path}`;
}
