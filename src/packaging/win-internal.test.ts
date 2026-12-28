import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { termMatcher } from './private-terms';
import { describeGate, scanPackage } from './scan';
import { syntheticPe } from './win-fixtures';
import { appImportProblems } from './win-postgres-io';
import { INTERNAL_MARKER, installerMetadataArgs, internalManifest, prerequisiteDeliveryProblems, privacyPlan } from './win-internal';
import { installerRefusal, parseWindowsRecord, type InstallerRequest, type WindowsRecord } from './win-record';

const root = path.resolve(__dirname, '..', '..');
const record: WindowsRecord = parseWindowsRecord(fs.readFileSync(path.join(root, 'third-party', 'windows', 'record.json'), 'utf8'));
const script = fs.readFileSync(path.join(root, 'desktop', 'nsis', 'installer.nsh'), 'utf8');
const fetchScript = fs.readFileSync(path.join(root, 'desktop', 'nsis', 'vc-runtime-fetch.ps1'), 'utf8');
const ready: InstallerRequest = { unpackedOnly: false, syntheticTerms: false, platform: 'win32', arch: 'x64', msvcRuntime: undefined, internalTest: true };

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-internal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a public build with no private terms is still not performed, so it is blocked', () => {
  assert.deepEqual(privacyPlan({ internalTest: false, synthetic: false }), { mode: 'scan' });
  const gate = scanPackage([], termMatcher([]), [], 'personal', []);
  assert.equal(gate.status, 'not-performed');
  assert.match(describeGate(gate), /NOT PASSED/);
});

test('--internal-test is the only way to skip the privacy scan, and it cannot take synthetic terms', () => {
  assert.deepEqual(privacyPlan({ internalTest: true, synthetic: false }), { mode: 'skip-internal' });
  assert.ok('refuse' in privacyPlan({ internalTest: true, synthetic: true }));
});

test('an internal installer needs the runtime rule, and never carries Microsoft\'s installer (ADR 1081)', () => {
  assert.equal(installerRefusal(record, ready), null);
  assert.match(installerRefusal(record, { ...ready, prerequisite: 'C:\\vc_redist.x64.exe' }) ?? '', /downloads Microsoft's installer at install time/);
  assert.match(installerRefusal(record, { ...ready, unpackedOnly: true }) ?? '', /makes an installer only/);
  assert.match(installerRefusal(record, { ...ready, syntheticTerms: true }) ?? '', /cannot be combined/);
  assert.match(installerRefusal(record, { ...ready, platform: 'darwin' }) ?? '', /Windows x64 only/);
});

test('a public build still runs the privacy scan; with no terms the scan is not performed and blocks the installer', () => {
  assert.deepEqual(privacyPlan({ internalTest: false, synthetic: false }), { mode: 'scan' });
  assert.equal(scanPackage([], termMatcher([]), [], 'personal', []).status, 'not-performed');
});

test('a local Microsoft runtime DLL is refused on the command line', () => {
  assert.match(installerRefusal(record, { ...ready, msvcRuntime: 'C:\\VC' }) ?? '', /DLL route is closed/);
});

test('the installer script downloads Microsoft\'s installer through the checked script, and its minimum matches the record', () => {
  const ok = { record, installerScript: script, fetchScript, appFileNames: ['Renaski.exe', 'ffmpeg.dll'] };
  assert.deepEqual(prerequisiteDeliveryProblems(ok), []);
  assert.match(prerequisiteDeliveryProblems({ ...ok, installerScript: script.replace('!insertmacro renaskiPrerequisite', '; removed') }).join(), /does not run the Microsoft/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, installerScript: script.replace('!define RENASKI_PREREQ_MIN_BLD 37025', '!define RENASKI_PREREQ_MIN_BLD 37024') }).join(), /MIN_BLD/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, installerScript: `${script}\n  !define RENASKI_PREREQ_FILE "x\\vc_redist.x64.exe"\n` }).join(), /carries Microsoft's installer/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, installerScript: `${script}\n      File /oname=$PLUGINSDIR\\vc_redist.x64.exe "x"\n` }).join(), /carries Microsoft's installer/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, installerScript: script.replace('https://aka.ms/vc14/vc_redist.x64.exe"', 'https://example.com/vc_redist.x64.exe"') }).join(), /not Microsoft's permalink/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, fetchScript: fetchScript.replace("CN=Microsoft Corporation, O=", "CN=Anyone, O=") }).join(), /signer/);
  assert.match(prerequisiteDeliveryProblems({ ...ok, appFileNames: ['resources/vc_redist.x64.exe'] }).join(), /in the Renaski payload/);
});

test('no Microsoft runtime DLL is ever in the Renaski payload', () => {
  for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    assert.match(prerequisiteDeliveryProblems({ record, installerScript: script, fetchScript, appFileNames: ['bin', `native/${dll}`] }).join(), /in the Renaski payload/);
  }
});

test('the three DLLs may be missing from the app only when the delivery rules hold', (t) => {
  const app = folder(t);
  fs.mkdirSync(path.join(app, 'native', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(app, 'native', 'bin', 'postgres.exe'), syntheticPe(['vcruntime140.dll']));
  const without = appImportProblems(app, 'native', new Set()).join('\n');
  assert.match(without, /vcruntime140\.dll/);
  const delivered = appImportProblems(app, 'native', new Set(['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']));
  assert.deepEqual(delivered, []);
});

test('the internal manifest carries the marker and cannot be published', () => {
  const m = internalManifest({ commit: 'abc', installer: 'INTERNAL-TEST-ONLY_x.exe', installerSha256: 'b'.repeat(64), recordVersion: record.msvcRuntime.source.version });
  assert.equal(m.marker, INTERNAL_MARKER);
  assert.equal(m.publish, 'never');
  assert.equal(m.release, 'blocked');
  assert.equal(m.signed, false);
});

test('the Windows configuration publishes nothing and the build always passes --publish never', () => {
  const config = fs.readFileSync(path.join(root, 'desktop', 'electron-builder.win.config.cjs'), 'utf8');
  assert.match(config, /publish: null/);
  const build = fs.readFileSync(path.join(root, 'src', 'scripts', 'desktop-build-win.ts'), 'utf8');
  assert.match(build, /'--publish', 'never'/);
});

test('the installer folder is named after the product, not the development package', () => {
  const identity = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'identity.json'), 'utf8')) as { productName: string };
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
  assert.deepEqual(installerMetadataArgs(identity.productName, app.version), ['--config.extraMetadata.name=Renaski', `--config.extraMetadata.version=${app.version}`]);
  const shell = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'package.json'), 'utf8')) as { name: string };
  assert.notEqual(shell.name, 'Renaski', 'the shell package is the development one; the installer must not take its name');
  assert.throws(() => installerMetadataArgs('Renaski/..\\x', '1.0.0'));
  assert.throws(() => installerMetadataArgs('', '1.0.0'));
  assert.throws(() => installerMetadataArgs('Renaski', '0.0.0-dev'));
});
