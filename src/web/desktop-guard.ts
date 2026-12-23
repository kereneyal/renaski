import type { MiddlewareHandler } from 'hono';
import { desktopMode } from '../local/desktop-mode';
import { logger } from '../logger';
import { DESKTOP_HOST, desktopAccessDecision, isDesktopToken, type DesktopAccess } from './desktop-access';

/*
 * The desktop access guard's state and middleware (ADR 1064, P1-2). The
 * decision is pure (`desktop-access.ts`); this holds this process's token and
 * bound port and turns a refusal into a status with no body worth reading.
 * It is the first middleware the dashboard runs, ahead of static files, the
 * health check and every route: nothing answers before it.
 */

let access: DesktopAccess | null = null;

/** Arms the guard with this launch's token. A malformed token is refused: the server must not start. */
export function armDesktopAccess(token: unknown): void {
  if (!isDesktopToken(token)) throw new Error('desktop access token is malformed');
  access = { token, port: null };
}

/** The port the dashboard bound, once it has: until then every request is refused. */
export function desktopAccessBound(port: number): void {
  if (!access) throw new Error('desktop access is not armed');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('bound port is not a port');
  access = { ...access, port };
}

/** Tests only: back to unarmed. */
export function resetDesktopAccess(): void {
  access = null;
}

/**
 * In desktop mode, or once armed (the tests), every request passes the
 * decision or is refused; otherwise — `npm start`, Docker, the route smoke —
 * it does nothing at all.
 */
export function desktopGuard(): MiddlewareHandler {
  return async (c, next) => {
    if (!access && !desktopMode(process.env)) return next();
    const verdict = desktopAccessDecision(
      {
        host: c.req.header('host'),
        origin: c.req.header('origin'),
        cookie: c.req.header('cookie'),
        secFetchSite: c.req.header('sec-fetch-site'),
        forwarded: Boolean(c.req.header('x-forwarded-host') || c.req.header('x-forwarded-for') || c.req.header('forwarded')),
        upgrade: Boolean(c.req.header('upgrade')),
      },
      access,
    );
    if (!verdict.ok) {
      // The rule and the path, never a header's value: the cookie is the token.
      const origin = c.req.header('origin');
      // The kind of origin only, never its value: a foreign origin and the opaque "null" are told apart in the log.
      const originKind = origin === undefined ? 'absent' : origin === 'null' ? 'null' : origin === `http://${DESKTOP_HOST}:${access?.port}` ? 'expected' : 'other';
      logger.warn({ method: c.req.method, path: c.req.path, reason: verdict.reason, originKind }, 'web: desktop request refused');
      return c.body(null, verdict.status, { 'Cache-Control': 'no-store' });
    }
    await next();
    // What the app's window loads never tells another site where it came from, and is never framed by one.
    // same-origin, not no-referrer: a form POST from a page with no-referrer is sent with Origin: null, and the window's own
    // locale form was then refused as a foreign origin. Referrers still never leave for another site.
    c.header('Referrer-Policy', 'same-origin');
    c.header('X-Frame-Options', 'DENY');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
  };
}
