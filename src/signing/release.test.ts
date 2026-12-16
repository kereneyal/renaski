import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SigningRefusal, describeCommand, signingCommands } from './commands';
import { isDeveloperIdSigned, parseCodesignDetails } from './details';
import { signingOrder } from './plan';
import { NO_LIBRARY_VALIDATION } from './policy';
import { DEFAULT_TIMESTAMP_URL, ENV, maskIdentity, readReleaseConfig } from './release';
import { signatureProblems, type FileFacts } from './verify';

const GOOD_ENV = { [ENV.identity]: 'Developer ID Application: Example Person (ABCDE12345)', [ENV.teamId]: 'ABCDE12345' };
const PEM = 'not-a-real-secret-value'; // a stand-in, to prove a variable is refused by name and its value never echoed

test('release config: the identity and Team ID come from the environment, validated, with Apple\'s timestamp', () => {
  const r = readReleaseConfig(GOOD_ENV);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.config, { identity: GOOD_ENV[ENV.identity], teamId: 'ABCDE12345', timestampUrl: DEFAULT_TIMESTAMP_URL });
  assert.deepEqual(readReleaseConfig({ ...GOOD_ENV, [ENV.identity]: 'A'.repeat(40) }).problems, []);
});

test('release config: missing, ad hoc, malformed and mismatched values are refused', () => {
  assert.match(readReleaseConfig({}).problems.join('|'), /not set/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.identity]: '-' }).problems.join('|'), /ad hoc/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.identity]: 'My Cert' }).problems.join('|'), /neither/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.teamId]: 'abc' }).problems.join('|'), /ten capital/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.teamId]: 'ZZZZZ99999' }).problems.join('|'), /does not end with the Team ID/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.timestampUrl]: 'http://evil.example/ts' }).problems.join('|'), /timestamp\.apple\.com/);
  assert.match(readReleaseConfig({ ...GOOD_ENV, [ENV.keychain]: '~/x.keychain-db' }).problems.join('|'), /absolute path/);
  assert.deepEqual(readReleaseConfig({ ...GOOD_ENV, [ENV.keychain]: '/Users/x/Library/Keychains/ci.keychain-db' }).problems, []);
});

test('release config: no variable accepts key material or a password', () => {
  for (const name of ['RENASKI_SIGN_PASSWORD', 'RENASKI_SIGN_P12', 'RENASKI_SIGN_CERTIFICATE', 'RENASKI_SIGN_PRIVATE_KEY_PEM']) {
    const r = readReleaseConfig({ ...GOOD_ENV, [name]: PEM });
    assert.match(r.problems.join('|'), new RegExp(`${name} is set`));
    assert.equal(r.config, undefined);
    assert.ok(!r.problems.join('|').includes(PEM), 'the value is never echoed');
  }
});

test('release config: a log shows the team and never the person\'s name', () => {
  assert.equal(maskIdentity(GOOD_ENV[ENV.identity]), 'Developer ID Application: … (ABCDE12345)');
  assert.equal(maskIdentity('A'.repeat(40)), 'AAAAAA…');
});

const cfg = readReleaseConfig(GOOD_ENV).config!;
const order = signingOrder(
  ['Contents/MacOS/Renaski', 'Contents/Frameworks/Renaski Helper.app/Contents/MacOS/Renaski Helper', 'Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres'],
  ['Contents/Frameworks/Renaski Helper.app'],
);

test('release commands: leaf first, the hardened runtime, Apple\'s timestamp, the identity, the policy\'s entitlements and no scaffold', () => {
  const cmds = signingCommands(order, { hardened: true, release: cfg });
  assert.equal(cmds.at(-1)!.path, '', 'the app last');
  assert.ok(cmds.findIndex((c) => c.path.endsWith('Renaski Helper')) < cmds.findIndex((c) => c.path === 'Contents/Frameworks/Renaski Helper.app'));
  for (const c of cmds) {
    assert.deepEqual(c.args.slice(0, 3), ['--force', '--sign', cfg.identity]);
    assert.ok(c.args.includes(`--timestamp=${DEFAULT_TIMESTAMP_URL}`));
    assert.ok(c.args.includes('runtime'));
    assert.ok(!c.entitlements.includes(NO_LIBRARY_VALIDATION), c.path);
    assert.ok(!c.args.includes('--timestamp=none'));
  }
  assert.deepEqual(cmds.find((c) => c.path.endsWith('/bin/postgres'))!.entitlements, []);
  assert.deepEqual(cmds.find((c) => c.path === 'Contents/MacOS/Renaski')!.entitlements, ['com.apple.security.cs.allow-jit']);
});

test('release commands: the scaffold, a changed entitlement list and no hardened runtime are refused', () => {
  assert.throws(() => signingCommands(order, { hardened: true, scaffold: true, release: cfg }), SigningRefusal);
  assert.throws(() => signingCommands(order, { hardened: true, release: cfg, entitlementsFor: () => [NO_LIBRARY_VALIDATION] }), SigningRefusal);
  assert.throws(() => signingCommands(order, { hardened: false, release: cfg }), SigningRefusal);
});

test('release commands: the log line names the team, not the person, and the engineering run is unchanged', () => {
  const [c] = signingCommands(order, { hardened: true, release: cfg });
  assert.ok(!describeCommand(c!, cfg).includes('Example Person'));
  assert.match(describeCommand(c!, cfg), /\(ABCDE12345\)/);
  const adhoc = signingCommands(order, { hardened: true, scaffold: true });
  assert.ok(adhoc.every((c2) => c2.args[2] === '-' && c2.args.includes('--timestamp=none') && c2.entitlements.includes(NO_LIBRARY_VALIDATION)));
});

const CHAIN = 'Authority=Developer ID Certification Authority\nAuthority=Apple Root CA\n';
const sig = (opts: { team?: string; name?: string; chain?: string; stamp?: boolean; runtime?: boolean } = {}): string => `Identifier=x
CodeDirectory v=20500 size=1 flags=${opts.runtime === false ? '0x0(none)' : '0x10000(runtime)'} hashes=1+1 location=embedded
Authority=Developer ID Application: ${opts.name ?? 'Example Person'} (${opts.team ?? 'ABCDE12345'})
${opts.chain ?? CHAIN}${opts.stamp === false ? '' : 'Timestamp=Nov 24, 2026 at 10:00:00\n'}TeamIdentifier=${opts.team ?? 'ABCDE12345'}
`;
const fact = (path: string, text: string, ents: string[] = [], verified = true): FileFacts => ({ path, kind: 'file', verified, info: parseCodesignDetails(text), entitlements: ents });
const rel = (facts: FileFacts[]): string => signatureProblems(facts, { mode: 'release', team: 'ABCDE12345' }).join(' | ');

test('verify (release): a sound Developer ID package passes; each way it can be wrong is named', () => {
  assert.equal(rel([fact('Contents/Resources/lib/a.dylib', sig()), fact('Contents/MacOS/Renaski', sig(), ['com.apple.security.cs.allow-jit'])]), '');
  assert.match(rel([fact('a.dylib', sig({ chain: 'Authority=Self Made CA\n' }))]), /certificate chain/);
  assert.match(rel([fact('a.dylib', sig({ team: 'ZZZZZ99999' }).replace('TeamIdentifier=ZZZZZ99999', 'TeamIdentifier=ABCDE12345'))]), /names a different team/);
  assert.match(rel([fact('a.dylib', sig({ runtime: false }))]), /hardened runtime/);
  assert.match(rel([fact('a.dylib', sig({ stamp: false }))]), /no secure timestamp/);
  assert.match(rel([fact('a.dylib', sig(), [], false)]), /does not verify/);
  assert.match(rel([fact('a.dylib', 'code object is not signed at all')]), /not signed/);
  assert.match(rel([fact('a.dylib', sig()), fact('b.dylib', sig({ team: 'ZZZZZ99999' }))]), /more than one Team ID/);
  assert.match(rel([fact('Contents/MacOS/Renaski', sig(), ['com.apple.security.cs.allow-jit', NO_LIBRARY_VALIDATION])]), /library validation off/);
  assert.match(rel([fact('Contents/Resources/lib/a.dylib', sig(), ['com.apple.security.cs.allow-jit'])]), /not in the policy/);
  assert.match(signatureProblems([fact('a', sig())], { mode: 'release', team: 'abc' }).join(' '), /ten letters or digits/);
});

test('no ad hoc over Developer ID: a Developer ID signature is told from an ad hoc and an unsigned one', () => {
  assert.equal(isDeveloperIdSigned(parseCodesignDetails(sig())), true);
  assert.equal(isDeveloperIdSigned(parseCodesignDetails('Identifier=x\nCodeDirectory v=20500 size=1 flags=0x10002(adhoc,runtime) hashes=1+1 location=embedded\nSignature=adhoc\nTeamIdentifier=not set\n')), false);
  assert.equal(isDeveloperIdSigned(parseCodesignDetails('code object is not signed at all')), false);
});
