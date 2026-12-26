import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { installerRefusal, parseWindowsRecord, type InstallerRequest } from './win-record';

const ROOT = path.resolve(__dirname, '..', '..');
const requireDesktop = createRequire(path.join(ROOT, 'desktop', 'package.json'));
const guard = requireDesktop('./win-build-guard.cjs') as {
  readProof(env: NodeJS.ProcessEnv, readFile?: (file: string) => string): string;
  checkArtifact(stage: string, target: string): void;
  PROOF_ENV: string;
  TOKEN_ENV: string;
};
const CONFIG = path.join(ROOT, 'desktop', 'electron-builder.win.config.cjs');
const TOKEN = 'a'.repeat(64);
const record = parseWindowsRecord(fs.readFileSync(path.join(ROOT, 'third-party', 'windows', 'record.json'), 'utf8'));

/** Loads the Windows configuration afresh, with exactly these two variables. */
function loadConfig(env: Partial<Record<string, string>>): unknown {
  const saved = { proof: process.env[guard.PROOF_ENV], token: process.env[guard.TOKEN_ENV] };
  delete process.env[guard.PROOF_ENV];
  delete process.env[guard.TOKEN_ENV];
  Object.assign(process.env, env);
  delete requireDesktop.cache[CONFIG];
  try {
    return requireDesktop(CONFIG);
  } finally {
    delete requireDesktop.cache[CONFIG];
    for (const [name, value] of [[guard.PROOF_ENV, saved.proof], [guard.TOKEN_ENV, saved.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function proofFile(t: TestContext, content: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-winguard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'win-build-proof.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

test('electron-builder run directly with the Windows configuration: it does not even load', (t) => {
  assert.throws(() => loadConfig({}), /desktop:build:win` only; run directly/);
  const good = proofFile(t, { format: 'renaski-win-build/1', stage: 'installer', token: TOKEN });
  for (const env of [
    { [guard.PROOF_ENV]: good },
    { [guard.TOKEN_ENV]: TOKEN },
    { [guard.PROOF_ENV]: good, [guard.TOKEN_ENV]: 'b'.repeat(64) },
    { [guard.PROOF_ENV]: good, [guard.TOKEN_ENV]: 'short' },
    { [guard.PROOF_ENV]: proofFile(t, '{'), [guard.TOKEN_ENV]: TOKEN },
    { [guard.PROOF_ENV]: proofFile(t, { format: 'other', stage: 'installer', token: TOKEN }), [guard.TOKEN_ENV]: TOKEN },
    { [guard.PROOF_ENV]: proofFile(t, { format: 'renaski-win-build/1', stage: 'publish', token: TOKEN }), [guard.TOKEN_ENV]: TOKEN },
    { [guard.PROOF_ENV]: path.join(os.tmpdir(), 'no-such-renaski-proof.json'), [guard.TOKEN_ENV]: TOKEN },
  ]) {
    assert.throws(() => loadConfig(env), /desktop:build:win` only; run directly/, JSON.stringify(env));
  }
});

test('an installer only at the stage the script reached after verification, and no other artifact at all', (t) => {
  const at = (stage: string) => loadConfig({ [guard.PROOF_ENV]: proofFile(t, { format: 'renaski-win-build/1', stage, token: TOKEN }), [guard.TOKEN_ENV]: TOKEN }) as {
    artifactBuildStarted: (c: { targetPresentableName: string }) => void;
    nsis: { deleteAppDataOnUninstall: boolean };
  };
  const unpacked = at('unpacked');
  assert.throws(() => unpacked.artifactBuildStarted({ targetPresentableName: 'nsis' }), /only after the unpacked app passed verification/);
  const installer = at('installer');
  assert.doesNotThrow(() => installer.artifactBuildStarted({ targetPresentableName: 'nsis' }));
  for (const other of ['zip', 'msi', 'appx', 'portable', 'nsis-web', '7z']) {
    assert.throws(() => installer.artifactBuildStarted({ targetPresentableName: other }), /is not made here/, other);
    assert.throws(() => unpacked.artifactBuildStarted({ targetPresentableName: other }), /is not made here/, other);
  }
  assert.equal(installer.nsis.deleteAppDataOnUninstall, false);
});

test('invented privacy terms never lead to an installer; they are for an unpacked verification alone', () => {
  const allowed = structuredClone(record);
  allowed.msvcRuntime.redistribution.ownerLicence = { edition: 'synthetic edition', declared: '2000-01-01' };
  allowed.msvcRuntime.redistribution.notice = 'synthetic notice';
  allowed.msvcRuntime.redistribution.packageLicence = 'synthetic licence';
  allowed.msvcRuntime.redistribution.pendingVerification = [];
  const ready: InstallerRequest = { unpackedOnly: false, syntheticTerms: false, platform: 'win32', arch: 'x64', msvcRuntime: undefined, prerequisite: 'C:\\vc_redist.x64.exe' };
  assert.equal(installerRefusal(allowed, ready), null, 'everything in place');
  assert.match(installerRefusal(allowed, { ...ready, syntheticTerms: true }) ?? '', /synthetic-terms clears nothing/);
  assert.equal(installerRefusal(allowed, { ...ready, syntheticTerms: true, unpackedOnly: true }), null);
  // The rest of the gate, as before.
  const unlicensed = structuredClone(record);
  unlicensed.msvcRuntime.redistribution.ownerLicence = null;
  assert.match(installerRefusal(unlicensed, ready) ?? '', /licensed Visual Studio users/);
  assert.match(installerRefusal(allowed, { ...ready, platform: 'darwin' }) ?? '', /Windows x64 only/);
  assert.match(installerRefusal(allowed, { ...ready, arch: 'arm64' }) ?? '', /Windows x64 only/);
  assert.match(installerRefusal(allowed, { ...ready, prerequisite: undefined }) ?? '', /--prerequisite/);
  assert.match(installerRefusal(allowed, { ...ready, msvcRuntime: 'C:\\VC' }) ?? '', /DLL route is closed/);
});

test('the build script asks installerRefusal before anything, and runs electron-builder only through the guard', () => {
  const script = fs.readFileSync(path.join(ROOT, 'src', 'scripts', 'desktop-build-win.ts'), 'utf8');
  const build = script.slice(script.indexOf('async function build()'));
  assert.ok(build.indexOf('installerRefusal(') < build.indexOf('npm(['), 'refused before any work');
  assert.match(build, /syntheticTerms: arg\('synthetic-terms'\) !== undefined/);
  assert.match(script, /RENASKI_WIN_BUILD_PROOF: proof,\s+RENASKI_WIN_BUILD_TOKEN: BUILD_TOKEN/);
  assert.equal((script.match(/, 'installer'\);/g) ?? []).length, 1, 'one installer call');
  // The installer stage comes after the verdict, and only when it passed.
  assert.ok(build.indexOf("'installer');") > build.indexOf('if (code !== 0 || unpackedOnly)'));
  assert.match(fs.readFileSync(CONFIG, 'utf8'), /const stage = guard\.readProof\(process\.env\);/);
});
