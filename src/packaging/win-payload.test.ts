import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { icnsEntries, icoFromIcns } from '../brand/ico';
import { PeError, peVersionString, readPe } from './pe';
import { forbiddenPath } from './rules';
import { syntheticPe, syntheticVersion } from './win-fixtures';
import { planWinPrune, unresolvedImports } from './win-postgres';
import { WinPayloadError, addMsvcRuntime, appImportProblems } from './win-postgres-io';
import { parseWindowsRecord, runtimeFileProblems, runtimeProblems } from './win-record';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8');
const record = parseWindowsRecord(read('third-party/windows/record.json'));

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-win-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a PE file: machine, imports (delayed ones too) and signature; other bytes are null, a broken one an error', () => {
  assert.deepEqual(readPe(syntheticPe(['KERNEL32.dll', 'VCRUNTIME140.dll'], { delayed: ['Extra.dll'], signed: true })), { machine: 'x64', imports: ['extra.dll', 'kernel32.dll', 'vcruntime140.dll'], signed: true });
  assert.equal(readPe(syntheticPe([], { machine: 0xaa64 }))?.machine, 'arm64');
  assert.equal(readPe(Buffer.from('#!/bin/sh\n'.repeat(20))), null);
  assert.throws(() => readPe(syntheticPe(['a.dll']).subarray(0, 0x300)), PeError);
  const version = Buffer.concat([Buffer.from('some code'), Buffer.from('VS_VERSION_INFO\0', 'utf16le'), syntheticVersion({ FileDescription: '', FileVersion: '9.9', ProductVersion: '1.15' })]);
  assert.deepEqual(['ProductVersion', 'FileVersion', 'FileDescription', 'CompanyName'].map((n) => peVersionString(version, n)), ['1.15', '9.9', null, null]);
  assert.equal(peVersionString(Buffer.from('nothing'), 'ProductVersion'), null);
});

test('an import resolves beside the program or in Windows; the Visual C++ runtime is in neither', () => {
  const server = { path: 'bin/postgres.exe', imports: ['kernel32.dll', 'api-ms-win-crt-heap-l1-1-0.dll', 'libssl-3-x64.dll', 'vcruntime140.dll'] };
  assert.deepEqual(unresolvedImports([server], ['LIBSSL-3-x64.dll']), [{ path: 'bin/postgres.exe', missing: 'vcruntime140.dll' }]);
  assert.deepEqual(unresolvedImports([server], ['libssl-3-x64.dll', 'vcruntime140.dll']), []);
});

test('pruning follows the import tables: a module that cannot load goes with its extension, and so does what nobody asks for', () => {
  const plan = planWinPrune({
    bin: [
      { path: 'bin/postgres.exe', imports: ['libssl.dll', 'msvcp140.dll'] }, { path: 'bin/initdb.exe', imports: ['libpq.dll'] }, { path: 'bin/pg_ctl.exe', imports: [] },
      { path: 'bin/libpq.dll', imports: ['libssl.dll'] }, { path: 'bin/libssl.dll', imports: [] }, { path: 'bin/libxslt.dll', imports: [] }, { path: 'bin/wx.dll', imports: [] },
    ],
    lib: [{ path: 'lib/plperl.dll', imports: ['postgres.exe', 'perl538.dll'] }, { path: 'lib/pgxml.dll', imports: ['postgres.exe', 'libxslt.dll'] }, { path: 'lib/libpq.dll', imports: [] }],
    libOther: ['iconv.lib'],
    controls: [{ name: 'plperl.control', text: "module_pathname = '$libdir/plperl'" }, { name: 'xml2.control', text: "module_pathname = '$libdir/pgxml'" }],
    extensionFiles: ['plperl.control', 'plperl--1.0.sql', 'xml2.control', 'xml2--1.1.sql'],
    catalogs: ['tr/LC_MESSAGES/postgres-16.mo'],
    supplied: new Set(['msvcp140.dll']),
  });
  assert.deepEqual(plan.remove, ['bin/wx.dll', 'lib/iconv.lib', 'lib/libpq.dll', 'lib/plperl.dll', 'share/extension/plperl--1.0.sql', 'share/extension/plperl.control', 'share/locale/tr/LC_MESSAGES/postgres-16.mo']);
  assert.deepEqual(plan.unloadable, [{ path: 'lib/plperl.dll', missing: 'perl538.dll' }]);
});

test('an unpacked app: a missing DLL, another architecture and a false .dll are each found', (t) => {
  const app = folder(t);
  const native = 'resources/app/pg/native';
  fs.mkdirSync(path.join(app, native, 'bin'), { recursive: true });
  const put = (p: string, d: Buffer): void => fs.writeFileSync(path.join(app, p), d);
  put('Renaski.exe', syntheticPe(['ffmpeg.dll', 'user32.dll']));
  put('ffmpeg.dll', syntheticPe([]));
  put(`${native}/bin/postgres.exe`, syntheticPe(['ws2_32.dll', 'vcruntime140.dll']));
  assert.deepEqual(appImportProblems(app, native), [`${native}/bin/postgres.exe needs vcruntime140.dll, which is neither in the package nor part of Windows`]);
  // A copy at the top of the app is not where the server looks.
  put('vcruntime140.dll', syntheticPe([]));
  assert.equal(appImportProblems(app, native).length, 1);
  fs.renameSync(path.join(app, 'vcruntime140.dll'), path.join(app, native, 'bin', 'vcruntime140.dll'));
  assert.deepEqual(appImportProblems(app, native), []);
  put('ffmpeg.dll', syntheticPe([], { machine: 0x14c }));
  assert.match(appImportProblems(app, native).join(), /ffmpeg\.dll is x86/);
  put('ffmpeg.dll', Buffer.from('not a library'));
  assert.throws(() => appImportProblems(app, native), WinPayloadError);
});

test('the Microsoft runtime stays out until the licence is on record, and then only the recorded bytes get in', (t) => {
  const unlicensed = structuredClone(record);
  unlicensed.msvcRuntime.redistribution.ownerLicence = null;
  assert.ok(runtimeProblems(unlicensed).some((p) => /licensed Visual Studio users/.test(p)), 'without the licence it is blocked');
  const native = folder(t);
  fs.mkdirSync(path.join(native, 'bin'));
  const from = folder(t);
  assert.throws(() => addMsvcRuntime(native, unlicensed, from), /licensed Visual Studio users/);

  const file = syntheticPe(['kernel32.dll'], { signed: true });
  const sha256 = createHash('sha256').update(file).digest('hex');
  const allowed = structuredClone(record);
  allowed.msvcRuntime.redistribution.ownerLicence = { edition: 'synthetic edition', declared: '2000-01-01' };
  allowed.msvcRuntime.redistribution.notice = 'synthetic notice';
  allowed.msvcRuntime.redistribution.packageLicence = 'synthetic licence';
  allowed.msvcRuntime.redistribution.pendingVerification = [];
  allowed.msvcRuntime.files = [{ ...allowed.msvcRuntime.files[1]!, sha256 }];
  assert.throws(() => addMsvcRuntime(native, allowed, from), /is missing/);
  fs.writeFileSync(path.join(from, 'vcruntime140.dll'), syntheticPe(['user32.dll'], { signed: true }));
  assert.throws(() => addMsvcRuntime(native, allowed, from), /is not the recorded/);
  assert.deepEqual(fs.readdirSync(path.join(native, 'bin')), []);
  fs.writeFileSync(path.join(from, 'vcruntime140.dll'), file);
  addMsvcRuntime(native, allowed, from);
  assert.deepEqual(fs.readFileSync(path.join(native, 'bin', 'vcruntime140.dll')), file);
  assert.match(runtimeFileProblems(allowed, [{ name: 'vcruntime140.dll', sha256, machine: 'x64', signed: false }]).join(), /not a signed x64/);
  assert.match(runtimeFileProblems(allowed, [{ name: 'vcruntime140.dll', sha256, machine: 'x64', signed: true }, { name: 'ucrtbase.dll', sha256, machine: 'x64', signed: true }]).join(), /not a recorded runtime file/);
});

test('SQL: the Windows bundle’s own scripts pass, and nothing else does', () => {
  const pg = 'resources/app/node_modules/@embedded-postgres/windows-x64/native/share';
  assert.equal(forbiddenPath(`${pg}/system_views.sql`), null);
  assert.equal(forbiddenPath(`${pg}/extension/citext--1.4.sql`), null);
  for (const bad of [`${pg}/backup/dump.sql`, 'resources/app/node_modules/@embedded-postgres/windows-x64/native/dump.sql', 'resources/app/node_modules/@embedded-postgres/darwin-arm64/native/share/dump.sql', 'resources/app/node_modules/other/native/share/dump.sql', 'resources/app/dump.sql']) {
    assert.match(forbiddenPath(bad) ?? '', /SQL/, bad);
  }
  assert.ok(forbiddenPath(`${pg}/db.json`) && forbiddenPath('resources/app/.env'));
});

test('the Windows icon is the approved macOS icon’s own pictures, byte for byte', () => {
  const icns = fs.readFileSync(path.join(ROOT, 'desktop/icon/Renaski.icns'));
  const ico = fs.readFileSync(path.join(ROOT, 'desktop/icon/Renaski.ico'));
  assert.ok(icoFromIcns(icns).equals(ico));
  const own = [...icnsEntries(icns).values()];
  assert.equal(ico.readUInt16LE(4), 5);
  for (let i = 0; i < 5; i++) {
    const at = ico.readUInt32LE(6 + i * 16 + 12);
    const png = ico.subarray(at, at + ico.readUInt32LE(6 + i * 16 + 8));
    assert.ok(own.some((o) => o.equals(png)));
  }
});

test('the installer: per user, one click, never elevates, keeps the person’s data, and ends nothing by force', () => {
  const config = read('desktop/electron-builder.win.config.cjs');
  for (const line of ['oneClick: true', 'perMachine: false', 'allowElevation: false', 'deleteAppDataOnUninstall: false', "arch: ['x64']", 'publish: null']) assert.ok(config.includes(line), line);
  assert.doesNotMatch(config, /deleteAppDataOnUninstall: true|certificate|signtool/i);
  const nsh = read('desktop/nsis/installer.nsh');
  const code = nsh.split('\n').filter((l) => !/^\s*;/.test(l)).join('\n');
  assert.match(code, /!macro customCheckAppRunning/);
  assert.match(code, /Renaski Desktop\\stop-requested/);
  assert.doesNotMatch(code, /taskkill|Stop-Process|TerminateProcess|KillProcess|RMDir|Delete \"\$APPDATA/i);
  assert.match(read('desktop/src/windows.ts'), new RegExp(`'${(JSON.parse(read('desktop/identity.json')) as { appId: string }).appId.replaceAll('.', '\\.')}'`));
});

/** The body of one `!macro name … !macroend` of the include, comments left out. */
function nsisMacro(name: string): string {
  const code = read('desktop/nsis/installer.nsh').split('\n').filter((l) => !/^\s*;/.test(l)).join('\n');
  const found = new RegExp(`^!macro ${name}\\b([\\s\\S]*?)^!macroend`, 'm').exec(code);
  assert.ok(found, `the include defines ${name}`);
  return found[1]!;
}

test('installer and uninstaller both refuse --delete-app-data, before they change anything', () => {
  // electron-builder inserts customInit in the installer's .onInit and customUnInit in the uninstaller's un.onInit.
  for (const hook of ['customInit', 'customUnInit']) assert.match(nsisMacro(hook), /^\s*!insertmacro renaskiRefuseDeleteAppData\s*$/, hook);
  const refuse = nsisMacro('renaskiRefuseDeleteAppData');
  // NSIS's own parser: GetOptions matches the option in any case and with any value after it.
  assert.match(refuse, /\$\{GetParameters\} \$R9\s+ClearErrors\s+\$\{GetOptions\} \$R9 "--delete-app-data" \$R8\s+\$\{IfNot\} \$\{Errors\}/);
  const branch = refuse.slice(refuse.indexOf('${IfNot} ${Errors}'), refuse.indexOf('${EndIf}'));
  assert.match(branch, /never deletes your data/);
  assert.match(branch, /SetErrorLevel 2\s+Quit/);
  assert.doesNotMatch(refuse, /RMDir|Delete |Rename/);
  // The registers it borrows are given back.
  assert.match(refuse, /Push \$R8\s+Push \$R9/);
  assert.match(refuse, /Pop \$R9\s+Pop \$R8\s*$/);
  assert.match(read('desktop/nsis/installer.nsh'), /!include FileFunc\.nsh/);
});

test('when Renaski does not close, Setup names what runs and gives a safe way out, and still ends nothing', () => {
  const probe = nsisMacro('renaskiProbe');
  assert.match(probe, /nsExec::ExecToStack/);
  assert.match(probe, /Select-Object -Unique -First 5/);
  assert.match(probe, /Pop \$R0\s+Pop \$R3/);
  const check = nsisMacro('customCheckAppRunning');
  assert.match(check, /Still running from Renaski's folder: \$R3/);
  assert.match(check, /sign out of Windows and sign in again/);
  assert.match(check, /MB_RETRYCANCEL[^\n]*\$R4[^\n]*\/SD IDCANCEL IDRETRY \+3\s+SetErrorLevel 1\s+Quit/);
  assert.doesNotMatch(check, /taskkill|Stop-Process|KillProcess|TerminateProcess/i);
  assert.match(read('docs/windows.md'), /refuse electron-builder's `--delete-app-data`/);
});

test('the record names the Postgres bundle and the Electron this checkout really locks', () => {
  type Lock = { packages: Record<string, { version: string; integrity: string }> };
  const pg = (JSON.parse(read('package-lock.json')) as Lock).packages[`node_modules/${record.postgres.package}`]!;
  assert.deepEqual([record.postgres.version, record.postgres.integrity], [pg.version, pg.integrity]);
  const electron = (JSON.parse(read('desktop/package-lock.json')) as Lock).packages['node_modules/electron']!.version;
  assert.equal(record.electron.version, electron);
  for (const url of [record.electron.url, record.ffmpeg.url]) assert.ok(url.includes(`/v${electron}/`), url);
  assert.ok(read('desktop/electron-builder.win.config.cjs').includes(`electronVersion: '${electron}'`));
});

test('a Windows profile’s key and sealed files are refused in any package, wherever they are planted', () => {
  for (const planted of [
    'secret-key.json',
    'resources/app/secret-key.json',
    'Renaski Desktop/secrets.sealed.json',
    'resources/app/dist/secrets.sealed.json',
    'Renaski Desktop/shell/Local State',
    'Contents/Resources/app/shell/Local State',
    'Renaski Desktop/secret-key.json.unusable-2026-12-17T10-20-30-456Z',
    'Renaski Desktop/secret-key.json.partial',
  ]) {
    assert.match(forbiddenPath(planted) ?? '', /forbidden file/, planted);
  }
  // The code that handles them is not one of them.
  for (const code of ['desktop/dist/src/desktop-shell/key-file.js', 'dist/secrets/seal.js', 'dist/secrets/store.js', 'desktop/dist/desktop/src/windows.js']) {
    assert.equal(forbiddenPath(code), null, code);
  }
});
