import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FETCH, FETCH_EXIT, fetchVerdict, parseVersion, prerequisiteDecision, redistOutcome, versionAtLeast, type DownloadedFacts } from './win-prereq';

const ROOT = path.resolve(__dirname, '..', '..');
const MIN = '14.52.37025.0';

test('a missing runtime needs the prerequisite; a silent install refuses instead of running Microsoft installer', () => {
  assert.deepEqual(prerequisiteDecision(null, MIN, false), { action: 'install' });
  const silent = prerequisiteDecision(null, MIN, true);
  assert.equal(silent.action, 'refuse');
  assert.match((silent as { reason: string }).reason, /14\.52\.37025\.0 or newer/);
});

test('a runtime below the minimum needs the prerequisite, including older builds of the same major version', () => {
  for (const v of ['14.52.37024.0', '14.51.99999.9', '14.0.24215.1', '13.9.0.0']) {
    assert.deepEqual(prerequisiteDecision(v, MIN, false), { action: 'install' }, v);
  }
  assert.equal(prerequisiteDecision('14.52.37024.0', MIN, true).action, 'refuse');
});

test('exactly the minimum is skipped', () => {
  assert.deepEqual(prerequisiteDecision('14.52.37025.0', MIN, false), { action: 'skip' });
  assert.deepEqual(prerequisiteDecision('14.52.37025.0', MIN, true), { action: 'skip' });
});

test('a newer runtime is skipped, compared part by part, not as text', () => {
  for (const v of ['14.52.37025.1', '14.52.37026.0', '14.53.0.0', '15.0.0.0', '14.100.1.0']) {
    assert.deepEqual(prerequisiteDecision(v, MIN, false), { action: 'skip' }, v);
  }
  assert.equal(versionAtLeast('14.100.1.0', MIN), true, 'text order would say 14.100 < 14.52');
});

test('an unreadable installed version refuses rather than guessing', () => {
  assert.equal(prerequisiteDecision('not a version', MIN, false).action, 'refuse');
  assert.equal(parseVersion('14.52.37025'), null, 'three parts are not a runtime version');
});

test('the NSIS installer carries the same minimum as the record', () => {
  const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'third-party/windows/record.json'), 'utf8'));
  const minimum: string = record.msvcRuntime.source.version;
  assert.equal(minimum, MIN);
  const nsis = fs.readFileSync(path.join(ROOT, 'desktop/nsis/installer.nsh'), 'utf8');
  const [major, minor, bld, rbld] = parseVersion(minimum)!;
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_MAJOR\\s+${major}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_MINOR\\s+${minor}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_BLD\\s+${bld}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_RBLD\\s+${rbld}\\b`));
  assert.match(nsis, /SetRegView 64/, 'the 32-bit installer reads the 64-bit registry view');
  assert.match(nsis, /Wow6432Node\)[\s\S]*?ReadRegDWORD \$R0 HKLM "\$\{RENASKI_PREREQ_KEY\}" "Major"/, 'and, where the 64-bit view has no key, the 32-bit one Microsoft documents');
  assert.match(nsis, /SOFTWARE\\Microsoft\\VisualStudio\\14\.0\\VC\\Runtimes\\x64/);
  assert.match(nsis, /\$\{Silent\}[\s\S]*SetErrorLevel 3[\s\S]*Quit/, 'silent setup refuses without running Microsoft installer');
});

// ADR 1081: setup downloads Microsoft's installer and checks it before running it.
const fetchScript = fs.readFileSync(path.join(ROOT, 'desktop', 'nsis', 'vc-runtime-fetch.ps1'), 'utf8');
const nsh = fs.readFileSync(path.join(ROOT, 'desktop', 'nsis', 'installer.nsh'), 'utf8');
const microsoft: DownloadedFacts = {
  finalUrl: 'https://download.visualstudio.microsoft.com/download/pr/x/VC_redist.x64.exe',
  bytes: 25_000_000,
  authenticodeStatus: 'Valid',
  signer: FETCH.publisher,
  chainRoot: 'CN=Microsoft Root Certificate Authority 2011, O=Microsoft Corporation, L=Redmond, S=Washington, C=US',
  productName: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.52.37025',
  companyName: 'Microsoft Corporation',
  fileVersion: '14.52.37025.0',
};

test('the downloaded file is run only when it is Microsoft\'s signed Visual C++ installer at the minimum or newer', () => {
  assert.equal(fetchVerdict(microsoft, '14.52.37025.0'), FETCH_EXIT.ok);
  assert.equal(fetchVerdict({ ...microsoft, fileVersion: '14.60.1.0' }, '14.52.37025.0'), FETCH_EXIT.ok);
  assert.equal(fetchVerdict({ ...microsoft, finalUrl: 'https://evil.example/vc_redist.x64.exe' }, '14.52.37025.0'), FETCH_EXIT.origin);
  assert.equal(fetchVerdict({ ...microsoft, finalUrl: 'https://microsoft.com.evil.example/x.exe' }, '14.52.37025.0'), FETCH_EXIT.origin);
  assert.equal(fetchVerdict({ ...microsoft, finalUrl: 'http://download.visualstudio.microsoft.com/x.exe' }, '14.52.37025.0'), FETCH_EXIT.origin);
  assert.equal(fetchVerdict({ ...microsoft, finalUrl: null }, '14.52.37025.0'), FETCH_EXIT.origin);
  assert.equal(fetchVerdict({ ...microsoft, bytes: 1000 }, '14.52.37025.0'), FETCH_EXIT.origin);
  assert.equal(fetchVerdict({ ...microsoft, authenticodeStatus: 'HashMismatch' }, '14.52.37025.0'), FETCH_EXIT.signature);
  assert.equal(fetchVerdict({ ...microsoft, authenticodeStatus: 'NotSigned' }, '14.52.37025.0'), FETCH_EXIT.signature);
  assert.equal(fetchVerdict({ ...microsoft, signer: 'CN=Microsoft Corporation Fake, O=Elsewhere' }, '14.52.37025.0'), FETCH_EXIT.publisher);
  assert.equal(fetchVerdict({ ...microsoft, chainRoot: 'CN=Some Other Root' }, '14.52.37025.0'), FETCH_EXIT.publisher);
  assert.equal(fetchVerdict({ ...microsoft, productName: 'Microsoft Edge' }, '14.52.37025.0'), FETCH_EXIT.product);
  assert.equal(fetchVerdict({ ...microsoft, fileVersion: '14.52.37024.0' }, '14.52.37025.0'), FETCH_EXIT.product);
  assert.equal(fetchVerdict({ ...microsoft, fileVersion: null }, '14.52.37025.0'), FETCH_EXIT.product);
});

test('the script on the machine and the installer hold the same URL, publisher, hosts and exit codes as the rule', () => {
  assert.ok(fetchScript.includes(`$Url = '${FETCH.url}'`));
  assert.ok(fetchScript.includes(`$Publisher = '${FETCH.publisher}'`));
  assert.ok(fetchScript.includes(`$RootPattern = '${FETCH.root.source}'`));
  assert.ok(fetchScript.includes(`$HostPattern = '${FETCH.host.source.replace(/\\\./g, '\\.')}'`));
  assert.ok(fetchScript.includes(`$MinBytes = ${FETCH.minBytes / 1024 / 1024}MB`) && fetchScript.includes(`$MaxBytes = ${FETCH.maxBytes / 1024 / 1024}MB`));
  for (const [name, code] of Object.entries(FETCH_EXIT)) if (code !== 0) assert.match(fetchScript, new RegExp(`exit ${code}\\b`), name);
  assert.ok(nsh.includes(`!define RENASKI_PREREQ_URL "${FETCH.url}"`));
  assert.match(nsh, /\$\{If\} \$R8 == 10\b/);
  assert.match(nsh, /\$\{ElseIf\} \$R8 != 0\b/);
  // The script only checks; setup runs the file in front of the person, so Microsoft's terms and UAC show.
  assert.doesNotMatch(fetchScript, /Start-Process|\/quiet|\/install/i);
  assert.match(nsh, /ExecWait '"\$PLUGINSDIR\\vcrt\\vc_redist\.x64\.exe"' \$R8/);
  assert.doesNotMatch(nsh, /vc_redist\.x64\.exe"[^\n]*\/(?:quiet|passive)/);
});

test('Microsoft\'s installer\'s exit codes: done, restart, cancelled, no permission, failed', () => {
  assert.equal(redistOutcome(0), 'installed');
  assert.equal(redistOutcome(1638), 'installed');
  assert.equal(redistOutcome(3010), 'restart');
  assert.equal(redistOutcome(1602), 'cancelled');
  assert.equal(redistOutcome(1223), 'no-permission');
  assert.equal(redistOutcome(5), 'no-permission');
  assert.equal(redistOutcome(1603), 'failed');
  for (const code of [1602, 1223, 5, 3010]) assert.match(nsh, new RegExp(`\\$R8 == ${code}\\b`));
  assert.match(nsh, /\$\{AndIf\} \$R8 != 1638/);
});
