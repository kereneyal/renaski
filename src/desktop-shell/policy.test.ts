import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP_COOKIE, newDesktopToken } from '../web/desktop-access';
import {
  allowedRequest,
  externalLink,
  isDashboardUrl,
  launcherEnv,
  readDesktopReady,
  sessionCookie,
  shellChannel,
  shellDataDir,
  shellProfile,
  shellSecretStore,
  windowsPath,
  DATA_SUBDIRS,
} from './policy';

// ADR 1064, P1-3: the development shell's rules. Every value here is made up.

test('the launcher’s environment is built key by key: nothing of the developer’s shell rides along', () => {
  const parent: NodeJS.ProcessEnv = {
    HOME: '/Users/synthetic-tester',
    LANG: 'en_US.UTF-8',
    PATH: '/opt/homebrew/bin:/usr/bin',
    TMPDIR: '/var/folders/zz/synthetic/T/',
    XDG_CACHE_HOME: '/Users/synthetic-tester/.cache',
    ANTHROPIC_API_KEY: 'synthetic-key',
    DATABASE_URL: 'postgresql://x:y@db.example.invalid/z',
    AI_PROVIDER: 'claude_code',
    NODE_OPTIONS: '--require /tmp/evil.js',
    APPLYPACK_KEYCHAIN_SERVICE: 'Renaski',
    RENASKI_DESKTOP_QA: '1',
  };
  const env = launcherEnv({ platform: 'darwin', parent, profile: 'production', dataDir: '/tmp/qa/Renaski Desktop', secretStore: 'file' });
  assert.deepEqual(env, {
    ELECTRON_RUN_AS_NODE: '1',
    APPLYPACK_DESKTOP: '1',
    APPLYPACK_DESKTOP_PROFILE: 'production',
    APPLYPACK_DATA_DIR: '/tmp/qa/Renaski Desktop',
    APPLYPACK_SECRET_STORE: 'file',
    APPLYPACK_NO_OPEN: '1',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: '/tmp/qa/Renaski Desktop/tmp',
    XDG_CACHE_HOME: '/tmp/qa/Renaski Desktop/cache',
    PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9',
    HOME: '/Users/synthetic-tester',
    LANG: 'en_US.UTF-8',
  });
  assert.ok(!Object.values(env).some((v) => v.includes('synthetic-key')));
  // Temporary files and the engine cache are the profile's own, not the parent's.
  assert.notEqual(env.TMPDIR, parent.TMPDIR);
  assert.notEqual(env.XDG_CACHE_HOME, parent.XDG_CACHE_HOME);
});

test('the build channel: a run from the repository and a local build are QA builds; a missing or other value is a release', () => {
  assert.equal(shellChannel(null, false), 'local-qa');
  assert.equal(shellChannel({ renaskiDesktop: { channel: 'local-qa' } }, true), 'local-qa');
  for (const pkg of [null, {}, { renaskiDesktop: {} }, { renaskiDesktop: { channel: 'release' } }, { renaskiDesktop: { channel: 'LOCAL-QA' } }, { renaskiDesktop: { channel: true } }, 'local-qa']) {
    assert.equal(shellChannel(pkg, true), 'release', JSON.stringify(pkg));
  }
});

test('the profile: development from the repository, production when packaged, development again only for a local QA build that asks', () => {
  assert.equal(shellProfile(false, 'local-qa', undefined), 'development');
  assert.equal(shellProfile(false, 'local-qa', 'production'), 'development');
  assert.equal(shellProfile(true, 'local-qa', undefined), 'production');
  assert.equal(shellProfile(true, 'local-qa', 'development'), 'development');
  assert.equal(shellProfile(true, 'release', 'development'), 'production', 'a release ignores the variable');
  assert.equal(shellProfile(true, 'local-qa', 'staging'), 'production');
});

test('the data folder and secret store: the profile’s own; QA overrides only in a QA build, and carrying the profile’s name', () => {
  const support = '/Users/synthetic-tester/Library/Application Support';
  assert.equal(shellDataDir(support, 'development', 'local-qa', undefined), `${support}/Renaski Desktop Dev`);
  assert.equal(shellDataDir(support, 'production', 'release', undefined), `${support}/Renaski Desktop`);
  assert.equal(shellDataDir(support, 'production', 'local-qa', '/tmp/qa-1/Renaski Desktop'), '/tmp/qa-1/Renaski Desktop');
  for (const bad of ['relative/Renaski Desktop', '/tmp/qa-1/Renaski', '/tmp/qa-1/Renaski Desktop Dev']) assert.throws(() => shellDataDir(support, 'production', 'local-qa', bad), bad);
  assert.equal(shellDataDir(support, 'production', 'release', '/tmp/qa-1/Renaski Desktop'), `${support}/Renaski Desktop`, 'a release ignores the override');
  assert.equal(shellSecretStore('darwin', 'release', undefined), 'keychain');
  assert.equal(shellSecretStore('darwin', 'local-qa', 'file'), 'file');
  assert.equal(shellSecretStore('darwin', 'release', 'file'), 'keychain', 'a release ignores the override');
  assert.equal(shellSecretStore('linux', 'release', undefined), 'file');
  assert.throws(() => shellSecretStore('darwin', 'local-qa', 'memory'));
});

test('desktop-ready is believed only as an http URL on 127.0.0.1 with a port, and a real token', () => {
  const token = newDesktopToken();
  assert.deepEqual(readDesktopReady({ type: 'desktop-ready', url: 'http://127.0.0.1:51234', token }), { origin: 'http://127.0.0.1:51234', url: 'http://127.0.0.1:51234/', token });
  for (const url of ['https://127.0.0.1:51234', 'http://localhost:51234', 'http://evil.example:51234', 'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:51234/x', 'http://a:b@127.0.0.1:51234', 'not a url']) {
    assert.equal(readDesktopReady({ type: 'desktop-ready', url, token }), null, url);
  }
  assert.equal(readDesktopReady({ type: 'desktop-ready', url: 'http://127.0.0.1:51234', token: 'short' }), null);
  assert.equal(readDesktopReady({ type: 'ready', url: 'http://127.0.0.1:51234', token }), null);
  assert.equal(readDesktopReady(null), null);
});

test('the window reaches its own origin only; its loading page and the developer tools aside', () => {
  const origin = 'http://127.0.0.1:51234';
  assert.equal(isDashboardUrl('http://127.0.0.1:51234/runs?x=1', origin), true);
  for (const other of ['http://127.0.0.1:51235/', 'http://localhost:51234/', 'https://127.0.0.1:51234/', 'https://example.com/', 'file:///etc/hosts', 'javascript:alert(1)']) {
    assert.equal(isDashboardUrl(other, origin), false, other);
    assert.equal(allowedRequest(other, origin), false, other);
  }
  assert.equal(allowedRequest('data:text/html;charset=utf-8,Starting', origin), true);
  assert.equal(allowedRequest('http://127.0.0.1:51234/static/app.css', null), false, 'before the dashboard is ready nothing of it loads');
});

test('a link leaves for the person’s browser only as https, http or mailto', () => {
  assert.equal(externalLink('https://example.com/a'), 'https://example.com/a');
  assert.equal(externalLink('mailto:someone@example.invalid'), 'mailto:someone@example.invalid');
  for (const bad of ['file:///etc/hosts', 'javascript:alert(1)', 'vscode://x', 'smb://host/share', 'not a url']) assert.equal(externalLink(bad), null, bad);
});

test('the cookie: this origin, HttpOnly, SameSite=Strict, Path=/, not Secure (plain http on loopback), no expiry', () => {
  const token = newDesktopToken();
  const ready = readDesktopReady({ type: 'desktop-ready', url: 'http://127.0.0.1:51234', token })!;
  assert.deepEqual(sessionCookie(ready), { url: 'http://127.0.0.1:51234/', name: DESKTOP_COOKIE, value: token, path: '/', httpOnly: true, secure: false, sameSite: 'strict' });
});

test('the shell makes four private subfolders and nothing else', () => {
  assert.deepEqual([...DATA_SUBDIRS], ['tmp', 'cache', 'logs', 'shell']);
});

test('Windows: the environment has its own temp folder, a PATH of known folders, and nothing of the person’s shell', () => {
  const parent: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Synth', APPDATA: 'C:\\Users\\Synth\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Synth\\AppData\\Local', ProgramFiles: 'C:\\Program Files',
    PATH: 'C:\\evil;C:\\Windows\\System32', TEMP: 'C:\\Users\\Synth\\AppData\\Local\\Temp', PATHEXT: '.EXE;.CMD', OPENAI_API_KEY: 'synthetic-key', NODE_OPTIONS: '--require evil',
  };
  const dataDir = 'C:\\Users\\Synth\\AppData\\Local\\Renaski Desktop';
  const env = launcherEnv({ platform: 'win32', parent, profile: 'production', dataDir, secretStore: 'sealed' });
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(env[key], `${dataDir}\\tmp`);
  assert.equal(env.XDG_CACHE_HOME, `${dataDir}\\cache`);
  assert.equal(env.PATH, windowsPath(parent));
  assert.deepEqual(env.PATH!.split(';'), [
    'C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\Wbem', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    'C:\\Program Files\\nodejs', 'C:\\Users\\Synth\\AppData\\Roaming\\npm', 'C:\\Users\\Synth\\.local\\bin',
  ]);
  assert.equal(env.PATHEXT, '.EXE;.CMD');
  assert.ok(!('OPENAI_API_KEY' in env) && !('NODE_OPTIONS' in env));
  assert.ok(windowsPath({ APPDATA: 'C:\\a;C:\\evil' }).split(';').every((d) => d.startsWith('C:\\Windows')), 'a folder that would add a second one is left out');
});

test('Windows: the secret store is the sealed one, whatever the build or a variable says', () => {
  for (const channel of ['release', 'local-qa'] as const) for (const asked of [undefined, 'file', 'keychain']) assert.equal(shellSecretStore('win32', channel, asked), 'sealed');
});
