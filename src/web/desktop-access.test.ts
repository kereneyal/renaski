import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { DESKTOP_COOKIE, desktopAccessDecision, desktopListenPlan, isDesktopToken, newDesktopToken, type AccessRequest, type DesktopAccess } from './desktop-access';
import { armDesktopAccess, desktopAccessBound, desktopGuard, resetDesktopAccess } from './desktop-guard';

// ADR 1064, P1-2. Every token below is made by the test; nothing is read from the machine.

const PORT = 51_234;
const access = (): DesktopAccess => ({ token: newDesktopToken(), port: PORT });
const good = (a: DesktopAccess, extra: AccessRequest = {}): AccessRequest => ({
  host: `127.0.0.1:${PORT}`,
  cookie: `${DESKTOP_COOKIE}=${a.token}`,
  ...extra,
});

describe('the token', () => {
  it('is 32 random bytes in base64url, new every launch', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newDesktopToken()));
    assert.equal(tokens.size, 200);
    for (const t of tokens) assert.ok(isDesktopToken(t));
    for (const bad of ['', 'short', `${newDesktopToken()}x`, newDesktopToken().replace(/./, '+'), 42, null, undefined]) assert.equal(isDesktopToken(bad), false);
  });
});

describe('desktopAccessDecision', () => {
  it('lets this launch’s window in, cookie among others, same-origin or no Origin at all', () => {
    const a = access();
    assert.deepEqual(desktopAccessDecision(good(a), a), { ok: true });
    assert.deepEqual(desktopAccessDecision(good(a, { cookie: `theme=dark; ${DESKTOP_COOKIE}=${a.token}; x=1` }), a), { ok: true });
    assert.deepEqual(desktopAccessDecision(good(a, { origin: `http://127.0.0.1:${PORT}`, secFetchSite: 'same-origin' }), a), { ok: true });
    assert.deepEqual(desktopAccessDecision(good(a, { secFetchSite: 'none' }), a), { ok: true });
  });

  it('refuses a missing, malformed, doubled or wrong token, and another launch’s', () => {
    const a = access();
    const cases: [AccessRequest, number][] = [
      [good(a, { cookie: null }), 401],
      [good(a, { cookie: 'theme=dark' }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE}=` }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE}=not-a-token` }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE}=${a.token}x` }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE}=${a.token}; ${DESKTOP_COOKIE}=${a.token}` }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE}=${newDesktopToken()}` }), 401],
      [good(a, { cookie: `${DESKTOP_COOKIE.toUpperCase()}=${a.token}` }), 401],
    ];
    for (const [req, status] of cases) assert.equal((desktopAccessDecision(req, a) as { status?: number }).status, status, JSON.stringify(req.cookie));
    // A restart (or the other profile) is another launch: its token opens nothing here.
    const restarted = access();
    assert.equal((desktopAccessDecision(good(a), restarted) as { status?: number }).status, 401);
  });

  it('refuses any other Host: a rebinding domain, localhost, IPv6, another port, none', () => {
    const a = access();
    for (const host of ['evil.example', `evil.example:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, `127.0.0.1:${PORT + 1}`, '127.0.0.1', `127.0.0.1.nip.io:${PORT}`, '', null]) {
      assert.equal((desktopAccessDecision(good(a, { host }), a) as { status?: number }).status, 421, String(host));
    }
  });

  it('refuses a foreign Origin, a cross-site fetch, a proxy and an upgrade, even with the right token', () => {
    const a = access();
    for (const origin of ['http://evil.example', `http://localhost:${PORT}`, `https://127.0.0.1:${PORT}`, 'null']) {
      assert.equal((desktopAccessDecision(good(a, { origin }), a) as { status?: number }).status, 403, origin);
    }
    for (const site of ['cross-site', 'same-site']) assert.equal((desktopAccessDecision(good(a, { secFetchSite: site }), a) as { status?: number }).status, 403);
    assert.equal((desktopAccessDecision(good(a, { forwarded: true }), a) as { status?: number }).status, 403);
    assert.equal((desktopAccessDecision(good(a, { upgrade: true }), a) as { status?: number }).status, 403);
  });

  it('refuses everything before the guard is armed and the port bound', () => {
    const a = access();
    assert.equal((desktopAccessDecision(good(a), null) as { status?: number }).status, 503);
    assert.equal((desktopAccessDecision(good(a), { token: a.token, port: null }) as { status?: number }).status, 503);
    assert.equal((desktopAccessDecision(good(a), { token: 'malformed', port: PORT }) as { status?: number }).status, 503);
  });

  it('never quotes a header in its reason', () => {
    const a = access();
    const verdict = desktopAccessDecision(good(a, { cookie: `${DESKTOP_COOKIE}=${newDesktopToken()}`, host: 'evil.example' }), a);
    assert.ok(!verdict.ok && !verdict.reason.includes('evil') && !verdict.reason.includes(a.token));
  });
});

describe('desktopListenPlan', () => {
  it('is 127.0.0.1 and a port the system hands out; nothing else is bound', () => {
    assert.deepEqual(desktopListenPlan({}), { hostname: '127.0.0.1', port: 0 });
    assert.deepEqual(desktopListenPlan({ WEB_HOST: '127.0.0.1', WEB_PORT: '0' }), { hostname: '127.0.0.1', port: 0 });
    for (const env of [{ WEB_HOST: '0.0.0.0' }, { WEB_HOST: '::' }, { WEB_HOST: 'localhost' }, { WEB_PORT: '4747' }]) assert.throws(() => desktopListenPlan(env), JSON.stringify(env));
  });
});

describe('the guard as middleware', () => {
  afterEach(() => resetDesktopAccess());

  /** A small app with the guard first, as app.ts has it: a static file, the health check and a write. */
  function mini() {
    const app = new Hono();
    app.use('*', desktopGuard());
    app.get('/static/app.css', (c) => c.text('body{}'));
    app.get('/health', (c) => c.text('ok'));
    app.post('/settings/x', (c) => c.text('written'));
    return app;
  }
  const headers = (token: string | null, host = `127.0.0.1:${PORT}`) => ({ host, ...(token && { cookie: `${DESKTOP_COOKIE}=${token}` }) });

  it('outside desktop mode, unarmed, it does nothing: npm start is unchanged', async () => {
    const res = await mini().request('/health', { headers: { host: 'localhost:4747' } });
    assert.equal(res.status, 200);
  });

  it('armed, it guards static files, the health check and writes, and adds no-referrer', async () => {
    const token = newDesktopToken();
    armDesktopAccess(token);
    desktopAccessBound(PORT);
    const app = mini();
    for (const [path, method] of [['/static/app.css', 'GET'], ['/health', 'GET'], ['/settings/x', 'POST']] as const) {
      const ok = await app.request(path, { method, headers: headers(token) });
      assert.equal(ok.status, 200, path);
      assert.equal(ok.headers.get('referrer-policy'), 'same-origin');
      const none = await app.request(path, { method, headers: headers(null) });
      assert.equal(none.status, 401, path);
      assert.equal(await none.text(), '', 'a refusal says nothing');
      assert.equal((await app.request(path, { method, headers: headers(token, `evil.example:${PORT}`) })).status, 421, path);
      assert.equal((await app.request(path, { method, headers: { ...headers(token), 'x-forwarded-host': `127.0.0.1:${PORT}` } })).status, 403, path);
      assert.equal((await app.request(path, { method, headers: { ...headers(token), upgrade: 'websocket', connection: 'Upgrade' } })).status, 403, path);
    }
    // A token in the URL authenticates nothing.
    assert.equal((await app.request(`/health?${DESKTOP_COOKIE}=${token}&token=${token}`, { headers: headers(null) })).status, 401);
  });

  it('the window\'s own form POST carries its exact origin and the session token: allowed; a foreign or null origin is refused', async () => {
    const token = newDesktopToken();
    armDesktopAccess(token);
    desktopAccessBound(PORT);
    const app = mini();
    const own = { ...headers(token), origin: `http://127.0.0.1:${PORT}`, 'sec-fetch-site': 'same-origin' };
    assert.equal((await app.request('/settings/x', { method: 'POST', headers: own })).status, 200);
    assert.equal((await app.request('/settings/x', { method: 'POST', headers: { ...own, origin: 'http://evil.example' } })).status, 403);
    assert.equal((await app.request('/settings/x', { method: 'POST', headers: { ...own, origin: 'null' } })).status, 403);
    assert.equal((await app.request('/settings/x', { method: 'POST', headers: { ...own, origin: `http://127.0.0.1:${PORT + 1}` } })).status, 403);
  });

  it('armed but not yet bound — the moment before the socket opens — it refuses everything', async () => {
    const token = newDesktopToken();
    armDesktopAccess(token);
    assert.equal((await mini().request('/health', { headers: headers(token) })).status, 503);
  });

  it('refuses to arm with a malformed token', () => {
    assert.throws(() => armDesktopAccess('not-a-token'));
    assert.throws(() => armDesktopAccess(undefined));
    assert.throws(() => desktopAccessBound(PORT), 'nothing to bind before it is armed');
  });

  it('is the first middleware the dashboard runs', () => {
    const source = readFileSync(path.join(__dirname, 'app.ts'), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
    assert.equal(source.indexOf('app.use('), source.indexOf("app.use('*', desktopGuard());"));
  });
});
