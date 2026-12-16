import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginItemFor, type LoginItemContext } from './login-item';
import { loginItemOffered } from './web/login-item-io';

// TASKS S5: the login entry each system reads, written for this checkout and this Node.
const MAC: LoginItemContext = {
  platform: 'darwin',
  home: '/Users/me',
  env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
  node: '/opt/homebrew/bin/node',
  launcher: '/Users/me/apps/Apply & Pack/dist/local/launcher.js',
  root: '/Users/me/apps/Apply & Pack',
  logFile: '/Users/me/Library/Application Support/Renaski/logs/launcher.log',
};

test('macOS: a launchd agent that runs npm start at login, with the PATH the CLIs need', () => {
  const item = loginItemFor(MAC)!;
  assert.equal(item.file, '/Users/me/Library/LaunchAgents/io.applypack.launcher.plist');
  assert.match(item.contents, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(item.contents, /<string>\/opt\/homebrew\/bin\/node<\/string><string>\/Users\/me\/apps\/Apply &amp; Pack\/dist\/local\/launcher.js<\/string><string>start<\/string>/);
  assert.match(item.contents, /<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/bin:\/bin<\/string>/);
  assert.match(item.contents, /<key>APPLYPACK_NO_OPEN<\/key><string>1<\/string>/);
  assert.ok(!item.contents.includes('APPLYPACK_DATA_DIR'), 'no data folder unless one was set');
  assert.deepEqual(item.enable, []);
});

test('Linux: a systemd user service, enabled and disabled by systemctl, every value quoted', () => {
  const item = loginItemFor({
    ...MAC,
    platform: 'linux',
    home: '/home/me',
    env: { PATH: '/usr/bin:/bin', APPLYPACK_DATA_DIR: '/data/100% mine' },
    node: '/usr/bin/node',
    launcher: '/home/me/applypack/dist/local/launcher.js',
    root: '/home/me/applypack',
  })!;
  assert.equal(item.file, '/home/me/.config/systemd/user/applypack.service');
  assert.match(item.contents, /^ExecStart="\/usr\/bin\/node" "\/home\/me\/applypack\/dist\/local\/launcher.js" "start"$/m);
  assert.match(item.contents, /^Environment="APPLYPACK_DATA_DIR=\/data\/100%% mine"$/m);
  assert.match(item.contents, /^WantedBy=default.target$/m);
  assert.deepEqual(item.enable.at(-1), ['systemctl', '--user', 'enable', 'applypack.service']);
  assert.deepEqual(item.disable, [['systemctl', '--user', 'disable', 'applypack.service']]);
  assert.equal(loginItemFor({ ...MAC, platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' } })!.file, '/cfg/systemd/user/applypack.service');
});

test('Windows: a script in the Startup folder that starts the launcher minimised', () => {
  const item = loginItemFor({
    ...MAC,
    platform: 'win32',
    home: 'C:\\Users\\me',
    env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', PATH: 'C:\\Windows;C:\\npm' },
    node: 'C:\\Program Files\\nodejs\\node.exe',
    launcher: 'C:\\apps\\applypack\\dist\\local\\launcher.js',
    root: 'C:\\apps\\applypack',
  })!;
  assert.equal(item.file, 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Renaski.cmd');
  assert.match(item.contents, /cd \/d "C:\\apps\\applypack"/);
  assert.match(item.contents, /start "Renaski" \/min "C:\\Program Files\\nodejs\\node.exe" "C:\\apps\\applypack\\dist\\local\\launcher.js" start/);
  assert.ok(item.contents.includes('\r\n'), 'cmd.exe line endings');
});

test('a system it cannot write for gets no entry', () => {
  assert.equal(loginItemFor({ ...MAC, platform: 'freebsd' }), null);
});

test('ADR 1064 B11: a desktop app is never offered the launchd agent or Startup script, npm start still is', () => {
  assert.equal(loginItemOffered(true, {}), true);
  assert.equal(loginItemOffered(false, {}), false);
  assert.equal(loginItemOffered(true, { APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'production' }), false);
  assert.equal(loginItemOffered(true, { APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'development' }), false);
});
