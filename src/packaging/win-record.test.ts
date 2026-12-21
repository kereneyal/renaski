import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseWindowsRecord, runtimeProblems } from './win-record';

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

test('the committed record keeps the runtime gate blocked while the package licence is pending', () => {
  const r = parseWindowsRecord(JSON.stringify(base));
  assert.equal(r.msvcRuntime.redistribution.packageLicence, 'PENDING_PACKAGE_LICENSE_VERIFICATION');
  const problems = runtimeProblems(r);
  assert.ok(problems.some((p) => /PENDING_PACKAGE_LICENSE_VERIFICATION/.test(p)), 'the pending licence blocks');
  assert.ok(problems.some((p) => /still awaiting verification/.test(p)), 'the pending evidence blocks');
});

test('the installer shows the Microsoft terms link and the runtime notice before it installs', () => {
  const licence = fs.readFileSync(path.join(ROOT, 'desktop/nsis/license.txt'), 'utf8');
  assert.match(licence, /https:\/\/visualstudio\.microsoft\.com\/license-terms\/vs2026-ga-visualcpp-v14-redist-runtime\//);
  assert.match(licence, /vc_redist\.x64\.exe, version 14\.52\.37025\.0/);
  assert.match(licence, /not already installed/);
  assert.match(licence, /"I Agree"/);
  const config = fs.readFileSync(path.join(ROOT, 'desktop/electron-builder.win.config.cjs'), 'utf8');
  assert.match(config, /license: path\.join\(__dirname, 'nsis', 'license\.txt'\)/);
  assert.match(config, /perMachine: false/);
  assert.match(config, /allowElevation: false/);
});
