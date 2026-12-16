import { randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * Who may talk to the desktop app's dashboard (ADR 1064, P1-2). Pure. The
 * launcher makes one random token per launch and hands it to the dashboard
 * and to the app that started it over their IPC channels — never on a command
 * line, in an environment variable, in a URL or in a log. The app's window
 * carries it as a cookie; every request without it, or addressed to any other
 * host than the exact loopback address and port the dashboard bound, or sent
 * from another origin, or through a proxy, is refused. There is no exception
 * for "local" requests: every program on this machine is local.
 *
 * Outside desktop mode none of this runs, and `npm start` is unchanged.
 */

/** The cookie the desktop app's window sends. HttpOnly, SameSite=Strict, Path=/; never Secure, the address is plain http on loopback. */
export const DESKTOP_COOKIE = 'renaski_desktop_session';
/** The one host the dashboard listens on in desktop mode. */
export const DESKTOP_HOST = '127.0.0.1';
const TOKEN_BYTES = 32;
/** 32 bytes in base64url: exactly 43 characters of that alphabet. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A fresh token for one launch. */
export function newDesktopToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Whether a value has a token's shape: a malformed one is refused before it is compared with anything. */
export function isDesktopToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_SHAPE.test(value);
}

export interface DesktopAccess {
  token: string;
  /** The port the dashboard actually bound; null until it has. */
  port: number | null;
}

/** The parts of a request the decision reads; nothing else of it is looked at. */
export interface AccessRequest {
  host?: string | null;
  origin?: string | null;
  cookie?: string | null;
  secFetchSite?: string | null;
  /** Any of X-Forwarded-Host, X-Forwarded-For, Forwarded: nothing proxies the desktop app. */
  forwarded?: boolean;
  /** An Upgrade header: the dashboard speaks no WebSocket. */
  upgrade?: boolean;
}

export type AccessVerdict = { ok: true } | { ok: false; status: 401 | 403 | 421 | 503; reason: string };

/** The cookie's value, read from a Cookie header; null when it is absent or appears more than once. */
function cookieValue(header: string | null | undefined): string | null {
  if (!header) return null;
  const values = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${DESKTOP_COOKIE}=`))
    .map((part) => part.slice(DESKTOP_COOKIE.length + 1));
  return values.length === 1 ? values[0]! : null;
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Whether one request may reach the dashboard. Checked in order: the guard is
 * set up and the port is bound; no proxy, no upgrade; the Host is exactly
 * 127.0.0.1:<the bound port> (a rebinding domain, `localhost`, another port or
 * IPv6 are all someone else); an Origin, when sent, is that same origin and a
 * browser's Sec-Fetch-Site is not cross-site; and the cookie carries this
 * launch's token. The reasons name the rule, never a header's value.
 */
export function desktopAccessDecision(req: AccessRequest, access: DesktopAccess | null): AccessVerdict {
  if (!access || !isDesktopToken(access.token) || access.port === null) {
    return { ok: false, status: 503, reason: 'desktop access is not set up' };
  }
  if (req.forwarded) return { ok: false, status: 403, reason: 'proxied request' };
  if (req.upgrade) return { ok: false, status: 403, reason: 'protocol upgrade' };
  const expectedHost = `${DESKTOP_HOST}:${access.port}`;
  if ((req.host ?? '').toLowerCase() !== expectedHost) return { ok: false, status: 421, reason: 'host is not the dashboard' };
  if (req.origin !== undefined && req.origin !== null && req.origin !== `http://${expectedHost}`) {
    return { ok: false, status: 403, reason: 'foreign origin' };
  }
  if (req.secFetchSite && req.secFetchSite !== 'same-origin' && req.secFetchSite !== 'none') {
    return { ok: false, status: 403, reason: 'cross-site request' };
  }
  const given = cookieValue(req.cookie);
  if (given === null) return { ok: false, status: 401, reason: 'no session cookie' };
  if (!isDesktopToken(given)) return { ok: false, status: 401, reason: 'malformed session cookie' };
  if (!sameToken(given, access.token)) return { ok: false, status: 401, reason: 'wrong session cookie' };
  return { ok: true };
}

/**
 * Where the dashboard listens in desktop mode: 127.0.0.1, on whatever port the
 * system hands it (port 0), so no other program's port is ever taken and no
 * bind can race. WEB_HOST may only say 127.0.0.1 and WEB_PORT only 0;
 * anything else is refused rather than bound.
 */
export function desktopListenPlan(env: NodeJS.ProcessEnv): { hostname: string; port: number } {
  const host = env.WEB_HOST?.trim() ?? '';
  const port = env.WEB_PORT?.trim() ?? '';
  if (host && host !== DESKTOP_HOST) throw new Error(`desktop mode listens on ${DESKTOP_HOST} only`);
  if (port && port !== '0') throw new Error('desktop mode takes the port the system hands it: WEB_PORT must be 0 or unset');
  return { hostname: DESKTOP_HOST, port: 0 };
}
