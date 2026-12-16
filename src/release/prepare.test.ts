import assert from 'node:assert/strict';
import { test } from 'node:test';
import { append, newLedger, type Ledger, type NewEntry } from './ledger';
import { PREPARED_FORMAT, PREPARED_GATE_IDS, PreparedManifestSchema, preparedDigests, preparedEvidence, preparedFormatProblem, preparedProblems, type PreparedManifest } from './prepare';

const COMMIT = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const APP = 'c'.repeat(64);
const HEAD = { commit: COMMIT, tree: TREE };
/** The LGPL source set an invented checkout's pins call for. */
const LGPL_NOW = { pinsSha256: '1'.repeat(64), files: [{ name: 'ffmpeg-source.tar.gz', sha256: '2'.repeat(64) }, { name: 'libiconv-1.19.tar.gz', sha256: '3'.repeat(64) }] };

function manifest(over: Partial<PreparedManifest> = {}): PreparedManifest {
  return {
    format: PREPARED_FORMAT,
    commit: COMMIT,
    tree: TREE,
    arch: 'arm64',
    appPath: 'build/arm64/builder/mac-arm64/Renaski.app',
    appSha256: APP,
    payloadSha256: 'd'.repeat(64),
    sbomSha256: 'e'.repeat(64),
    identitySha256: 'f'.repeat(64),
    iconSha256: null,
    components: { electron: '45.6.1', postgres: '16.16' },
    lgplSources: LGPL_NOW,
    ...over,
  };
}

/** A clean prepare run: the four pre-sign gates measured on the unsigned app, with the owner's terms. */
function cleanLedger(): Ledger {
  let ledger = newLedger({ mode: 'prepare', commit: COMMIT, termSource: 'personal' });
  const entry = (step: string, gate: string, extra: Partial<NewEntry> = {}): void => {
    ledger = append(ledger, { at: '2026-12-07T00:00:00Z', step, gate, artifact: 'unsigned-app', sha256: APP, ok: true, detail: 'measured', ...extra });
  };
  entry('build', 'build-integrity');
  entry('validate-payload', 'native-closure');
  entry('validate-payload', 'sbom-licenses');
  entry('privacy-local', 'privacy-local');
  return ledger;
}

function problemsOf(over: { manifest?: Partial<PreparedManifest>; ledger?: Ledger; head?: typeof HEAD; appOnDiskSha256?: string; lgplNow?: typeof LGPL_NOW } = {}): string[] {
  return preparedProblems({
    lgplNow: over.lgplNow ?? LGPL_NOW,
    manifest: manifest(over.manifest),
    ledger: over.ledger ?? cleanLedger(),
    head: over.head ?? HEAD,
    appOnDiskSha256: over.appOnDiskSha256 ?? APP,
  });
}

test('prepare: a clean run against the checkout holds every prepared gate', () => {
  assert.deepEqual(problemsOf(), []);
  const evidence = preparedEvidence({ manifest: manifest(), ledger: cleanLedger(), head: HEAD, appOnDiskSha256: APP, lgplNow: LGPL_NOW });
  assert.ok(evidence.usable, 'the ledger is usable');
  assert.deepEqual(preparedDigests(manifest()), { 'unsigned-app': APP });
  assert.deepEqual([...PREPARED_GATE_IDS], ['build-integrity', 'native-closure', 'sbom-licenses', 'privacy-local']);
});

test('prepare: a commit that is not the checkout refuses the evidence', () => {
  assert.match(problemsOf({ head: { commit: 'f'.repeat(40), tree: TREE } }).join('|'), /prepared build is commit aaaaaaaaaaaa, the checkout is ffffffffffff/);
});

test('prepare: a tree that differs from the checkout tree refuses the evidence, even with the same commit', () => {
  assert.match(problemsOf({ head: { commit: COMMIT, tree: 'f'.repeat(40) } }).join('|'), /tree differs from the checkout tree/);
});

test('prepare: an application changed after it was prepared refuses the evidence', () => {
  assert.match(problemsOf({ appOnDiskSha256: 'e'.repeat(64) }).join('|'), /changed after it was prepared/);
});

test('prepare: synthetic privacy terms never hold the privacy gate', () => {
  const synthetic = newLedger({ mode: 'prepare', commit: COMMIT, termSource: 'synthetic' });
  assert.match(problemsOf({ ledger: { ...cleanLedger(), termSource: 'synthetic' } }).join('|'), /synthetic terms/);
  assert.equal(synthetic.termSource, 'synthetic');
});

test('prepare: an engineering or release ledger is refused, whatever its entries say', () => {
  assert.match(problemsOf({ ledger: { ...cleanLedger(), mode: 'engineering' } }).join('|'), /engineering run, not a prepare run/);
  assert.match(problemsOf({ ledger: { ...cleanLedger(), mode: 'release' } }).join('|'), /release run, not a prepare run/);
});

/** A clean run with the privacy entry replaced: the other three gates stay measured. */
function withPrivacyEntry(entry: Partial<NewEntry> | null): Ledger {
  const base = cleanLedger();
  const kept = base.entries.filter((e) => e.gate !== 'privacy-local');
  const rebuilt = kept.reduce((l, e) => append(l, { at: e.at, step: e.step, gate: e.gate, artifact: e.artifact, sha256: e.sha256, ok: e.ok, detail: e.detail, source: e.source }), newLedger({ mode: 'prepare', commit: COMMIT, termSource: 'personal' }));
  if (entry === null) return rebuilt;
  return append(rebuilt, { at: '2026-12-07T00:00:00Z', step: 'privacy-local', gate: 'privacy-local', artifact: 'unsigned-app', sha256: APP, ok: true, detail: 'measured', ...entry });
}

test('prepare: a failed privacy check holds nothing; a missing one holds nothing', () => {
  const failed = withPrivacyEntry({ ok: false, detail: 'the privacy scan found something' });
  assert.match(problemsOf({ ledger: failed }).join('|'), /privacy-local does not hold on the prepared evidence: the check failed/);

  const missing = withPrivacyEntry(null);
  assert.match(problemsOf({ ledger: missing }).join('|'), /privacy-local does not hold on the prepared evidence: no evidence was recorded/);
});

test('prepare: a replayed or simulated check never holds a gate', () => {
  const recorded = withPrivacyEntry({ source: 'recorded', detail: 'replayed' });
  assert.match(problemsOf({ ledger: recorded }).join('|'), /was recorded, not measured/);
  const simulated = withPrivacyEntry({ source: 'simulated', detail: 'made up' });
  assert.match(problemsOf({ ledger: simulated }).join('|'), /was simulated, not measured/);
});

test('prepare: a signature in the run refuses it, and so does any entry about a signed or imaged artifact', () => {
  const signed = { ...cleanLedger(), entries: cleanLedger().entries.map((e, i) => (i === 3 ? { ...e, identity: 'adhoc' as const } : e)) };
  assert.match(problemsOf({ ledger: signed }).join('|'), /signed the application: a prepare run never signs/);

  let imaged = cleanLedger();
  imaged = append(imaged, { at: 't', step: 'make-dmg', artifact: 'dmg', sha256: '0'.repeat(64), ok: true, detail: 'made' });
  assert.match(problemsOf({ ledger: imaged }).join('|'), /is about the dmg, which a prepare run never makes/);
});

test('prepare: an edited entry breaks the chain and refuses the run', () => {
  const ledger = cleanLedger();
  const tampered = { ...ledger, entries: ledger.entries.map((e, i) => (i === 0 ? { ...e, detail: 'edited after the run' } : e)) };
  assert.match(problemsOf({ ledger: tampered }).join('|'), /was changed after it was written/);
});

test('prepare: a ledger about another commit than its manifest is refused', () => {
  const other = { ...cleanLedger(), commit: 'f'.repeat(40) };
  assert.match(problemsOf({ ledger: other }).join('|'), /names another commit than the manifest/);
});

test('prepare: the manifest is strict about its shape and keeps the app inside the folder', () => {
  assert.doesNotThrow(() => PreparedManifestSchema.parse(manifest()));
  assert.throws(() => PreparedManifestSchema.parse({ ...manifest(), extra: true }));
  assert.throws(() => PreparedManifestSchema.parse(manifest({ appPath: '../outside/Renaski.app' })));
  assert.throws(() => PreparedManifestSchema.parse(manifest({ appPath: '/Applications/Renaski.app' })));
  assert.throws(() => PreparedManifestSchema.parse({ ...manifest(), arch: 'x86' }));
  assert.throws(() => PreparedManifestSchema.parse({ ...manifest(), appSha256: 'XYZ' }));
  assert.throws(() => PreparedManifestSchema.parse({ ...manifest(), format: 'renaski-prepared-manifest/0' }));
});

test('prepare: an attestation can never hold a prepared machine gate', () => {
  // With no ledger at all, a machine gate is still open: there is no attestation path for it to take.
  const evidence = preparedEvidence({ manifest: manifest(), ledger: newLedger({ mode: 'prepare', commit: COMMIT, termSource: 'personal' }), head: HEAD, appOnDiskSha256: APP, lgplNow: LGPL_NOW });
  assert.equal(evidence.usable, null);
  assert.ok(evidence.problems.some((p) => /privacy-local does not hold/.test(p)));
});

test('prepared: a folder prepared before the LGPL source set, or with another set, is refused and says why', () => {
  // The old format (no LGPL source set) is named, with what to do.
  const { lgplSources: _drop, ...old } = manifest();
  assert.match(preparedFormatProblem({ ...old, format: 'renaski-prepared-manifest/1' }) ?? '', /made before the LGPL source set was required: prepare again with --sources/);
  assert.match(preparedFormatProblem(old) ?? '', /not well formed/);
  assert.equal(preparedFormatProblem(manifest()), null);
  // Sources checked against other pins (another commit's), or a set that lacks or changes a file.
  assert.match(problemsOf({ lgplNow: { ...LGPL_NOW, pinsSha256: '9'.repeat(64) } }).join('|'), /other pins than this checkout/);
  assert.match(problemsOf({ manifest: { lgplSources: { ...LGPL_NOW, files: LGPL_NOW.files.slice(1) } } }).join('|'), /not the one this checkout's pins call for/);
  assert.match(problemsOf({ manifest: { lgplSources: { ...LGPL_NOW, files: [{ name: 'ffmpeg-source.tar.gz', sha256: '4'.repeat(64) }, LGPL_NOW.files[1]!] } } }).join('|'), /not the one this checkout's pins call for/);
  assert.equal(preparedEvidence({ manifest: manifest({ lgplSources: { ...LGPL_NOW, pinsSha256: '9'.repeat(64) } }), ledger: cleanLedger(), head: HEAD, appOnDiskSha256: APP, lgplNow: LGPL_NOW }).usable, null);
});
