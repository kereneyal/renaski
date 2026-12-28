import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gnuLibraryProblems, parseWindowsRecord, runtimeProblems } from './win-record';

const ROOT = path.resolve(__dirname, '..', '..');
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'third-party/windows/record.json'), 'utf8'));

/** The committed record with the owner's licence and notice set, and the given extra runtime fields. */
function cleared(extra: Record<string, unknown>) {
  const r = structuredClone(base);
  r.msvcRuntime.redistribution.ownerLicence = { edition: 'Visual Studio Community 2022 (individual licensed user)', declared: '2026-12-20' };
  r.msvcRuntime.redistribution.packageLicence = 'synthetic licence';
  r.msvcRuntime.redistribution.pendingVerification = [];
  r.msvcRuntime.redistribution.notice = 'notice text';
  Object.assign(r.msvcRuntime.redistribution, extra);
  return parseWindowsRecord(JSON.stringify(r));
}

test('a PENDING package licence keeps the runtime blocked, and the problem names it', () => {
  const problems = runtimeProblems(cleared({ packageLicence: 'PENDING_PACKAGE_LICENSE_VERIFICATION' }));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /PENDING_PACKAGE_LICENSE_VERIFICATION/);
  assert.match(problems[0]!, /14\.52\.37025\.0/);
});

test('any entry in pendingVerification keeps the runtime blocked, and the problem lists every entry', () => {
  const problems = runtimeProblems(cleared({ pendingVerification: ['Authenticode subject of vc_redist.x64.exe', 'SBOM entry for the three runtime files'] }));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /still awaiting verification.*Authenticode subject of vc_redist\.x64\.exe; SBOM entry for the three runtime files/);
});

test('the two pending markers survive parsing, so the gate sees them', () => {
  const r = cleared({ packageLicence: 'PENDING_PACKAGE_LICENSE_VERIFICATION', pendingVerification: ['EULA name'] });
  assert.equal(r.msvcRuntime.redistribution.packageLicence, 'PENDING_PACKAGE_LICENSE_VERIFICATION');
  assert.deepEqual(r.msvcRuntime.redistribution.pendingVerification, ['EULA name']);
});

test('with nothing pending and the licence and notice recorded, the runtime gate is open', () => {
  assert.deepEqual(runtimeProblems(cleared({ packageLicence: 'verified', pendingVerification: [] })), []);
  assert.deepEqual(runtimeProblems(cleared({})), []);
});

test('the committed record opens the bootstrapper route on the observed package, with nothing pending', () => {
  const r = parseWindowsRecord(JSON.stringify(base));
  assert.equal(r.msvcRuntime.redistribution.packageLicence, 'Microsoft Visual C++ V14 Redistributable and Runtime 2026, Last Updated: October 1, 2025');
  assert.deepEqual(r.msvcRuntime.redistribution.pendingVerification, []);
  assert.deepEqual(runtimeProblems(r), []);
  assert.equal(r.msvcRuntime.source.resolvedUrl, 'https://download.visualstudio.microsoft.com/download/pr/c5d455ba-0384-409f-a5c4-c8faba4b0205/7ACA0477C32519E54D888102ECF02495C8C05F83D61858A73BF75958DDC29835/VC_redist.x64.exe');
});

test('the installer shows the Microsoft terms link and says the runtime is downloaded from Microsoft, not included (ADR 1081)', () => {
  const licence = fs.readFileSync(path.join(ROOT, 'desktop/nsis/license.txt'), 'utf8');
  assert.match(licence, /https:\/\/visualstudio\.microsoft\.com\/license-terms\/vs2026-ga-visualcpp-v14-redist-runtime\//);
  assert.match(licence, /version 14\.52\.37025\.0 or newer/);
  assert.match(licence, /installer does not include it/);
  assert.match(licence, /https:\/\/aka\.ms\/vc14\/vc_redist\.x64\.exe/);
  assert.match(licence, /https:\/\/learn\.microsoft\.com\/cpp\/windows\/latest-supported-vc-redist/);
  assert.doesNotMatch(licence, /included unmodified/);
  const config = fs.readFileSync(path.join(ROOT, 'desktop/electron-builder.win.config.cjs'), 'utf8');
  assert.match(config, /license: path\.join\(__dirname, 'nsis', 'license\.txt'\)/);
  assert.match(config, /perMachine: false/);
  assert.match(config, /allowElevation: false/);
});

test('the GNU libraries go into a package only as the reviewed bytes', () => {
  const r = structuredClone(base);
  const files = (sha: string | null) => [{ name: 'libiconv-2.dll', version: '1.19.1', sha256: sha }, { name: 'libintl-9.dll', version: '1.0', sha256: sha }];
  const given = [{ name: 'libiconv-2.dll', sha256: 'a'.repeat(64) }, { name: 'libintl-9.dll', sha256: 'a'.repeat(64) }];
  r.gnuLibraries.files = files(null);
  assert.match(gnuLibraryProblems(parseWindowsRecord(JSON.stringify(r)), given).join('|'), /no digest is recorded yet/);
  r.gnuLibraries.files = files('a'.repeat(64));
  assert.deepEqual(gnuLibraryProblems(parseWindowsRecord(JSON.stringify(r)), given), []);
  assert.match(gnuLibraryProblems(parseWindowsRecord(JSON.stringify(r)), [given[0]!]).join('|'), /libintl-9\.dll was not handed/);
  assert.match(gnuLibraryProblems(parseWindowsRecord(JSON.stringify(r)), [given[0]!, { name: 'libintl-9.dll', sha256: 'b'.repeat(64) }]).join('|'), /libintl-9\.dll is b+, the reviewed build is a+/);
  delete r.gnuLibraries;
  assert.match(gnuLibraryProblems(parseWindowsRecord(JSON.stringify(r)), given).join('|'), /names no GNU libraries/);
});

test('the build script and the record name the same tarballs, signer and toolchain', () => {
  const script = fs.readFileSync(path.join(ROOT, 'desktop/scripts/build-gnu-dlls.sh'), 'utf8');
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/windows-gnu-dlls.yml'), 'utf8');
  const lib = parseWindowsRecord(JSON.stringify(base)).gnuLibraries!;
  for (const s of lib.sources) {
    assert.ok(script.includes(s.sha256), `${s.name}'s digest is in the script`);
    assert.ok(script.includes(s.name.replace(/\.tar\.gz$/, '')), `${s.name} is the script's`);
    assert.ok(script.includes(`SIGNER=${s.signer}`));
  }
  assert.ok(workflow.includes(lib.toolchain.image.replace(/^debian:trixie/, 'debian:trixie')), 'the workflow runs the recorded image');
  assert.ok(workflow.includes(lib.toolchain.snapshot.replace(/\/$/, '')), 'the workflow reads the recorded snapshot');
  for (const [pkg, version] of Object.entries(lib.toolchain.packages)) assert.ok(workflow.includes(`${pkg}=${version}`), `${pkg}=${version} is pinned in the workflow`);
});

test('the record leaves d3dcompiler_47.dll out of the package, and says why', () => {
  const r = parseWindowsRecord(JSON.stringify(base));
  assert.deepEqual(r.electron.omit.map((o) => o.file), ['d3dcompiler_47.dll']);
  assert.match(r.electron.omit[0]!.why, /System32/);
  assert.ok(r.openForRelease.some((o) => o.id === 'd3dcompiler-removal'), 'running without it stays open until a Windows machine shows it');
  const noOmit = structuredClone(base);
  delete noOmit.electron.omit;
  assert.deepEqual(parseWindowsRecord(JSON.stringify(noOmit)).electron.omit, []);
  const bad = structuredClone(base);
  bad.electron.omit = [{ file: '../d3dcompiler_47.dll', why: 'a path is not a file name of the zip' }];
  assert.throws(() => parseWindowsRecord(JSON.stringify(bad)));
});
