import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseLgplSources, type LgplSources } from '../sbom/lgpl-sources';
import {
  appleAcceptedRecord,
  artifactSetProblems,
  type AppleAcceptanceFacts,
  appleAcceptanceProblems,
  parseAcceptanceLog,
  buildManifest,
  buildPublicationLedger,
  canonicalJson,
  dmgName,
  expectedArtifacts,
  manifestDigest,
  nativeArchProblems,
  noticesName,
  publicationFiles,
  recordNames,
  sbomName,
  setSums,
  type CandidateFile,
  type CheckoutFacts,
  type ReleaseArch,
  type SetInput,
  type StagedFile,
} from './artifact-set';
import type { ReadFile } from '../packaging/architecture';
import { append, newLedger, type Ledger, type RunMode } from './ledger';

// The release artifact set: both images and the LGPL corresponding source, one manifest, one publication ledger.
// Every file here is invented except the pins, which are the repository's own.

const repo = path.resolve(__dirname, '..', '..');
const pins = parseLgplSources(fs.readFileSync(path.join(repo, 'third-party', 'lgpl-sources.json'), 'utf8'));
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
const COMMIT = 'a'.repeat(40);
const CHECKOUT: CheckoutFacts = { commit: COMMIT, tree: 'b'.repeat(40), version: '9.9.9', electron: pins.ffmpeg.electron.version, chromium: pins.ffmpeg.chromium, lgplPinsSha256: 'c'.repeat(64) };
const AT = '2026-12-13T00:00:00.000Z';
const R = recordNames(CHECKOUT.version);
const RELEASE_MANIFEST_FILE = R.manifest;
const PUBLICATION_LEDGER_FILE = R.ledger;
const RELEASE_SUMS_FILE = R.sums;
const LGPL_MANIFEST_NAME = R.lgplManifest;

const lgplManifest = (p: LgplSources = pins): string =>
  `${JSON.stringify({ format: 'renaski-lgpl-sources-manifest/1', pins: 'third-party/lgpl-sources.json', archives: [
    { file: p.ffmpeg.sourceArchive.file, sha256: p.ffmpeg.sourceArchive.sha256, bytes: p.ffmpeg.sourceArchive.bytes, tarSha256: p.ffmpeg.sourceArchive.tarSha256 },
    { file: 'libiconv-1.19.tar.gz', sha256: p.libiconv.sha256, bytes: p.libiconv.bytes },
    { file: 'libiconv-1.19.tar.gz.sig', sha256: p.libiconv.signatureSha256, bytes: 228 },
  ] }, null, 2)}\n`;
const notices = (electron = CHECKOUT.electron): string => `Third-party notices\nLGPL LIBRARIES AND THEIR SOURCE\nThe FFmpeg library in this package is Electron ${electron}'s codec-free build of FFmpeg.\n- GNU libiconv 1.19: ${pins.libiconv.url}\nREPLACING AN LGPL LIBRARY\n`;

/** A run ledger that made an image: a release (notarized and authorized) or a rehearsal (signed only). */
function runLedger(mode: RunMode, image: string, commit = COMMIT): Ledger {
  let l = newLedger({ mode, commit, termSource: mode === 'release' ? 'personal' : 'synthetic' });
  l = append(l, { at: AT, step: 'sign-dmg', gate: 'dmg-signed', artifact: 'signed-dmg', sha256: image, ok: true, detail: 'signed' });
  if (mode === 'release') {
    l = append(l, { at: AT, step: 'staple', gate: 'stapled', artifact: 'notarized-dmg', sha256: image, ok: true, detail: 'stapled' });
    l = append(l, { at: AT, step: 'authorize', ok: true, detail: 'every gate holds, strictly' });
  }
  return l;
}

interface Fixture {
  input: SetInput;
  /** The bytes of every published file, by name (sources by their pinned digest only). */
  files: Map<string, StagedFile>;
}

/** What desktop-release.ts reads about a good stapled image: Apple accepted its signed image, same code directory, staple and Gatekeeper fine. */
const SIGNED = (arch: ReleaseArch): string => sha(`signed image ${arch}`);
const goodAcceptance = (arch: ReleaseArch, stapledSha256: string): AppleAcceptanceFacts => ({
  stapledSha256,
  signedSha256: SIGNED(arch),
  stapledCodeDirectoryHash: 'd'.repeat(40),
  signedCodeDirectoryHash: 'd'.repeat(40),
  log: { jobId: arch === 'arm64' ? '28f9e327-5b2b-4053-8f36-86abdda11460' : '0b4eaf1a-4ba0-45ec-ad9b-f18d789be0de', status: 'Accepted', sha256: SIGNED(arch), issues: 0 },
  logSha256: sha(`log ${arch}`),
  stapleValidates: true,
  gatekeeperNotarized: true,
});

/** A complete set, sealed exactly as the command seals one. `edit` changes the staged files before sealing. With `stapled`, each image is the stapled copy of the signed image its run measured. */
const EXE = 'Contents/MacOS/Renaski';
const FW = 'Contents/Frameworks/Electron Framework.framework/Electron Framework';
/** An app as the release check reads it from a mounted image: the executable, Electron's framework, a helper and a text file. */
const app = (exe: ReadFile['slices'], rest: ReadFile['slices'] = exe): ReadFile[] => [
  { path: EXE, slices: exe },
  { path: FW, slices: rest },
  { path: 'Contents/Resources/app/node_modules/x/x.node', slices: rest },
  { path: 'Contents/Info.plist', slices: null },
];
const NATIVE = { arm64: app(['arm64']), x64: app(['x86_64']) };

function sealed(mode: RunMode = 'release', edit: (files: Map<string, StagedFile>, texts: Map<string, string>) => void = () => {}, stapled = false): Fixture {
  const files = new Map<string, StagedFile>();
  const texts = new Map<string, string>();
  const put = (name: string, text: string): void => {
    texts.set(name, text);
    files.set(name, { name, bytes: Buffer.byteLength(text), sha256: sha(text) });
  };
  for (const e of expectedArtifacts(pins, CHECKOUT.version)) {
    if (e.pinned) files.set(e.name, { name: e.name, bytes: e.pinned.bytes ?? 228, sha256: e.pinned.sha256 });
    else if (e.role === 'lgpl-sources-manifest') put(e.name, lgplManifest());
    else if (e.role === 'notices') put(e.name, notices());
    else put(e.name, `${e.role} ${e.arch} ${e.name}`);
  }
  edit(files, texts);
  const runs = (['arm64', 'x64'] as ReleaseArch[]).flatMap((arch) => {
    const img = files.get(dmgName(CHECKOUT.version, arch));
    if (!img) return [];
    return stapled ? [{ arch, ledger: runLedger(mode, SIGNED(arch)), appleAccepted: appleAcceptedRecord(goodAcceptance(arch, img.sha256)) }] : [{ arch, ledger: runLedger(mode, img.sha256) }];
  });
  const manifest = buildManifest({ checkout: CHECKOUT, pins, mode, staged: [...files.values()], runs });
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const ledgerText = `${JSON.stringify(buildPublicationLedger(manifest, AT), null, 2)}\n`;
  const mf = { name: RELEASE_MANIFEST_FILE, bytes: Buffer.byteLength(manifestText), sha256: sha(manifestText) };
  const lf = { name: PUBLICATION_LEDGER_FILE, bytes: Buffer.byteLength(ledgerText), sha256: sha(ledgerText) };
  const sumsText = setSums([...manifest.artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256 })), mf, lf]);
  const listing: CandidateFile[] = [...files.values(), mf, lf, { name: RELEASE_SUMS_FILE, bytes: Buffer.byteLength(sumsText), sha256: sha(sumsText) }].map((f) => ({ ...f, kind: 'file' as const }));
  return {
    files,
    input: {
      manifestText,
      ledgerText,
      sumsText,
      listing,
      pins,
      checkout: CHECKOUT,
      runs: Object.fromEntries(runs.map((r) => [r.arch, r.ledger])),
      notices: Object.fromEntries((['arm64', 'x64'] as ReleaseArch[]).flatMap((a) => (texts.has(noticesName(CHECKOUT.version, a)) ? [[a, texts.get(noticesName(CHECKOUT.version, a))!]] : []))),
      lgplManifestText: texts.get(LGPL_MANIFEST_NAME),
      architecture: NATIVE,
      ...(stapled && { acceptance: Object.fromEntries(runs.map((r) => [r.arch, goodAcceptance(r.arch, files.get(dmgName(CHECKOUT.version, r.arch))!.sha256)])) }),
    },
  };
}

const problems = (input: SetInput): string => artifactSetProblems(input).problems.join('|');

test('artifact set: a complete release set is exact and publishable, and its manifest names every file once', () => {
  const { input } = sealed();
  const v = artifactSetProblems(input);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.notPublishable, []);
  const m = v.manifest!;
  assert.equal(m.artifacts.length, 10, 'two images with notices and SBOM, two LGPL archives, the signature and the lgpl:sources manifest');
  assert.deepEqual(m.artifacts.filter((a) => a.arch === 'shared').map((a) => a.name).sort(), [LGPL_MANIFEST_NAME, pins.ffmpeg.sourceArchive.file, 'libiconv-1.19.tar.gz', 'libiconv-1.19.tar.gz.sig'].sort());
  const ff = m.artifacts.find((a) => a.name === pins.ffmpeg.sourceArchive.file)!;
  assert.deepEqual([ff.role, ff.licence, ff.version, ff.relation, ff.sha256, ff.bytes], ['lgpl-source', 'LGPL-2.1-or-later', pins.ffmpeg.version, 'release', pins.ffmpeg.sourceArchive.sha256, pins.ffmpeg.sourceArchive.bytes]);
  assert.match(ff.upstream ?? '', new RegExp(pins.ffmpeg.commit));
  assert.equal(m.artifacts.find((a) => a.name === noticesName('9.9.9', 'x64'))!.relation, `dmg:${dmgName('9.9.9', 'x64')}`);
  assert.deepEqual(m.components, { electron: CHECKOUT.electron, chromium: CHECKOUT.chromium, ffmpeg: pins.ffmpeg.version, libiconv: '1.19' });
  // No absolute path, user name or host in what is published.
  assert.doesNotMatch(input.manifestText + input.ledgerText, /\/Users\/|\/home\/|\/private\/|\/var\/folders/);
  assert.equal(manifestDigest(m), v.manifestSha256);
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
  // The upload order: every file, then the records.
  assert.deepEqual(publicationFiles(m, input.listing).slice(-3).map((f) => f.name), [PUBLICATION_LEDGER_FILE, RELEASE_MANIFEST_FILE, RELEASE_SUMS_FILE]);
});

test('artifact set: a missing FFmpeg source, libiconv source or signature leaves the set incomplete', () => {
  assert.match(problems(sealed('release', (f) => f.delete(pins.ffmpeg.sourceArchive.file)).input), new RegExp(`${pins.ffmpeg.sourceArchive.file.replaceAll('.', '\\.')} \\(lgpl-source, shared\\) is missing`));
  assert.match(problems(sealed('release', (f) => f.delete('libiconv-1.19.tar.gz')).input), /libiconv-1\.19\.tar\.gz \(lgpl-source, shared\) is missing/);
  assert.match(problems(sealed('release', (f) => f.delete('libiconv-1.19.tar.gz.sig')).input), /libiconv-1\.19\.tar\.gz\.sig \(upstream-signature, shared\) is missing/);
  assert.match(problems(sealed('release', (f) => f.delete(LGPL_MANIFEST_NAME)).input), /Renaski-9\.9\.9-lgpl-sources-manifest\.json .* is missing/);
});

test('artifact set: a source archive with another digest or size than the pin is refused, even when the manifest agrees with it', () => {
  const other = sealed('release', (f) => f.set(pins.ffmpeg.sourceArchive.file, { name: pins.ffmpeg.sourceArchive.file, bytes: pins.ffmpeg.sourceArchive.bytes, sha256: '0'.repeat(64) }));
  assert.match(problems(other.input), /is not the pinned archive/);
  const size = sealed('release', (f) => f.set('libiconv-1.19.tar.gz', { name: 'libiconv-1.19.tar.gz', bytes: 1, sha256: pins.libiconv.sha256 }));
  assert.match(problems(size.input), /libiconv-1\.19\.tar\.gz is not the pinned archive/);
  // A file on disk that differs from the manifest.
  const { input } = sealed();
  const listing = input.listing.map((f) => (f.name === 'libiconv-1.19.tar.gz' ? { ...f, sha256: '1'.repeat(64) } : f));
  assert.match(problems({ ...input, listing }), /libiconv-1\.19\.tar\.gz on disk is not the file the manifest names/);
  // An lgpl:sources manifest that describes other archives.
  assert.match(problems({ ...input, lgplManifestText: lgplManifest({ ...pins, ffmpeg: { ...pins.ffmpeg, sourceArchive: { ...pins.ffmpeg.sourceArchive, tarSha256: '2'.repeat(64) } } }) }), /names another FFmpeg tar/);
});

test('artifact set: another FFmpeg or libiconv version, or another Electron, than the payload is refused', () => {
  const { input } = sealed();
  const m = JSON.parse(input.manifestText) as { components: Record<string, string> };
  const edited = (k: string, v: string) => ({ ...input, manifestText: JSON.stringify({ ...m, components: { ...m.components, [k]: v } }) });
  assert.match(problems(edited('ffmpeg', 'git-2027-01-01-0000000000')), /names FFmpeg git-2027-01-01-0000000000, the pins/);
  assert.match(problems(edited('libiconv', '1.18')), /names libiconv 1\.18, the pins 1\.19/);
  assert.match(problems(edited('electron', '45.5.0')), /is for Electron 45\.5\.0, the checkout pins/);
  // The checkout moved to another Electron than the LGPL pins are for.
  assert.match(problems({ ...input, checkout: { ...CHECKOUT, electron: '46.0.0' } }), /LGPL pins are for Electron .*, the checkout pins 46\.0\.0/);
  // Notices of another build.
  assert.match(problems({ ...input, notices: { ...input.notices, x64: notices('45.5.0') } }), /x64 notices are not for Electron/);
  assert.match(problems({ ...input, notices: { ...input.notices, arm64: 'no LGPL section' } }), /arm64 notices do not carry the LGPL section/);
});

test('artifact set: one architecture alone is not a release, and an image must be the one its run ledger measured', () => {
  const one = sealed('release', (f) => {
    for (const n of [...f.keys()].filter((n) => n.includes('-x64'))) f.delete(n);
  });
  assert.match(problems(one.input), /the set has no x64 run: a release needs both architectures/);
  const { input } = sealed();
  assert.match(problems({ ...input, runs: { arm64: input.runs.arm64 } }), /x64 run ledger was not given/);
  assert.match(problems({ ...input, runs: { ...input.runs, x64: runLedger('release', '3'.repeat(64)) } }), /x64 run ledger is not the one the set was sealed with|x64 image is not the one its run ledger measured/);
  assert.match(problems({ ...input, runs: { ...input.runs, arm64: runLedger('release', input.runs.arm64!.entries[0]!.sha256!, 'f'.repeat(40)) } }), /arm64 image was built from commit ffffffffffff/);
});

test('artifact set: an edited manifest or publication ledger is refused', () => {
  const { input } = sealed();
  // A manifest edited after sealing: its digest no longer ends the ledger, and its bytes are not the listed ones.
  const m = JSON.parse(input.manifestText) as { artifacts: { name: string; licence: string | null }[] };
  m.artifacts.find((a) => a.name === pins.ffmpeg.sourceArchive.file)!.licence = 'MIT';
  const edited = JSON.stringify(m);
  const got = problems({ ...input, manifestText: edited });
  assert.match(got, /does not end with this manifest/);
  assert.match(got, /Renaski-9\.9\.9-release-manifest\.json on disk is not the text that was checked/);
  assert.match(got, /is described as something else/);
  // A ledger entry changed, or an entry appended after the seal.
  const l = JSON.parse(input.ledgerText) as Ledger;
  l.entries[0]!.detail = 'changed';
  assert.match(problems({ ...input, ledgerText: JSON.stringify(l) }), /Renaski-9\.9\.9-publication-ledger\.json does not hold: entry 1 .* was changed after it was written/);
  const appended = append(JSON.parse(input.ledgerText) as Ledger, { at: AT, step: 'lgpl-source', sha256: '4'.repeat(64), ok: true, detail: 'late-source.tar.gz' });
  assert.match(problems({ ...input, ledgerText: JSON.stringify(appended) }), /does not end with this manifest/);
  assert.match(problems({ ...input, manifestText: '{"format":"renaski-release-manifest/0"}' }), /is not a release manifest/);
});

test('artifact set: a file in no manifest, a name twice, a link or a climbing name is refused', () => {
  const { input } = sealed();
  // A file nobody sealed (a source added after the ledger was written).
  assert.match(problems({ ...input, listing: [...input.listing, { name: 'extra-source.tar.gz', kind: 'file', bytes: 1, sha256: '5'.repeat(64) }] }), /extra-source\.tar\.gz is in the folder and in no manifest/);
  // A name listed twice in the manifest.
  const m = JSON.parse(input.manifestText) as { artifacts: unknown[] };
  assert.match(problems({ ...input, manifestText: JSON.stringify({ ...m, artifacts: [...m.artifacts, m.artifacts[0]] }) }), /is listed more than once/);
  // Two names a case-insensitive disk takes for one.
  assert.match(problems({ ...input, listing: [...input.listing, { name: RELEASE_SUMS_FILE.toLowerCase(), kind: 'file', bytes: 1, sha256: '6'.repeat(64) }] }), /are the same name to a case-insensitive disk/);
  // A link, a folder, a name that climbs or hides.
  const swap = (name: string, f: Partial<CandidateFile>) => input.listing.map((x) => (x.name === name ? { ...x, ...f } : x));
  assert.match(problems({ ...input, listing: swap('libiconv-1.19.tar.gz', { kind: 'symlink', sha256: undefined }) }), /libiconv-1\.19\.tar\.gz is a symlink, not a regular file/);
  assert.match(problems({ ...input, listing: [...input.listing, { name: '../escape', kind: 'file', bytes: 1, sha256: '7'.repeat(64) }] }), /"\.\.\/escape" is not a name a release file may have/);
  assert.match(problems({ ...input, listing: [...input.listing, { name: '.hidden', kind: 'dir', bytes: 0 }] }), /"\.hidden" is not a name|\.hidden is a dir/);
  // SHA256SUMS that lists other files.
  assert.match(problems({ ...input, sumsText: input.sumsText.split('\n').slice(1).join('\n') }), /Renaski-9\.9\.9-SHA256SUMS does not list exactly the files of the set/);
});

test('artifact set: sources held to another commit\'s pins, or a set of another commit, are refused', () => {
  const { input } = sealed();
  assert.match(problems({ ...input, checkout: { ...CHECKOUT, lgplPinsSha256: 'd'.repeat(64) } }), /held to other LGPL pins than this checkout has/);
  assert.match(problems({ ...input, checkout: { ...CHECKOUT, commit: 'e'.repeat(40) } }), /the set is of commit aaaaaaaaaaaa, the checkout is eeeeeeeeeeee/);
  assert.match(problems({ ...input, checkout: { ...CHECKOUT, tree: 'e'.repeat(40) } }), /another tree/);
});

test('artifact set: a complete rehearsal set is exact but never publishable', () => {
  const v = artifactSetProblems(sealed('engineering').input);
  assert.deepEqual(v.problems, []);
  assert.match(v.notPublishable.join('|'), /comes from a run in engineering mode, not a release/);
  assert.match(v.notPublishable.join('|'), /sealed in engineering mode, not as a release/);
  // A release run that did not authorize its image.
  const { input } = sealed();
  const unauthorized = { ...input.runs.arm64!, entries: input.runs.arm64!.entries.slice(0, -1) };
  assert.match(artifactSetProblems({ ...input, runs: { ...input.runs, arm64: unauthorized } }).problems.join('|'), /not the one the set was sealed with/);
});

test('artifact set: every public name is deterministic, carries the version, and is the same in the set, the manifest, the ledger and the check', () => {
  const names = (v: string) => [...expectedArtifacts(pins, v).map((e) => e.name), recordNames(v).manifest, recordNames(v).ledger, recordNames(v).sums].sort();
  assert.deepEqual(names('9.9.9'), names('9.9.9'));
  assert.deepEqual(names('9.9.9'), [
    'Renaski-9.9.9-SHA256SUMS',
    'Renaski-9.9.9-arm64-THIRD_PARTY_NOTICES.txt',
    'Renaski-9.9.9-arm64.cdx.json',
    'Renaski-9.9.9-arm64.dmg',
    'Renaski-9.9.9-lgpl-sources-manifest.json',
    'Renaski-9.9.9-publication-ledger.json',
    'Renaski-9.9.9-release-manifest.json',
    'Renaski-9.9.9-x64-THIRD_PARTY_NOTICES.txt',
    'Renaski-9.9.9-x64.cdx.json',
    'Renaski-9.9.9-x64.dmg',
    'ffmpeg-git-2026-08-25-e5441fe421-electron-v45.8.2-source.tar.gz',
    'libiconv-1.19.tar.gz',
    'libiconv-1.19.tar.gz.sig',
  ]);
  // Each name carries a version: the app's, FFmpeg's and Electron's, or libiconv's.
  for (const n of names('9.9.9')) assert.match(n, /9\.9\.9|e5441fe421-electron-v45\.8\.2|libiconv-1\.19/, n);
  for (const n of names('9.9.9')) assert.match(n, /^[A-Za-z0-9][A-Za-z0-9._-]*$/, `${n} is one segment, with no path or host`);
  // The sealed set uses exactly these names everywhere.
  const { input } = sealed();
  const v = artifactSetProblems(input);
  assert.deepEqual([...v.manifest!.artifacts.map((a) => a.name), RELEASE_MANIFEST_FILE, PUBLICATION_LEDGER_FILE, RELEASE_SUMS_FILE].sort(), names('9.9.9'));
  assert.deepEqual(input.listing.map((f) => f.name).sort(), names('9.9.9'));
  const ledger = JSON.parse(input.ledgerText) as Ledger;
  assert.equal(ledger.entries.at(-1)!.detail, RELEASE_MANIFEST_FILE);
  for (const s of v.manifest!.artifacts.filter((a) => a.arch === 'shared')) assert.ok(ledger.entries.some((e) => e.detail === s.name));
  for (const a of ['arm64', 'x64'] as const) assert.ok(ledger.entries.some((e) => e.detail.includes(dmgName('9.9.9', a))));
  assert.equal(sbomName('9.9.9', 'x64'), 'Renaski-9.9.9-x64.cdx.json');
});

// --- stapled images: Apple's steps outside the pipeline --------------------------------------------------------

test('artifact set: a stapled image stands for the signed image its run measured, and is what the set publishes', () => {
  const f = sealed('release', () => {}, true);
  const v = artifactSetProblems(f.input);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.notPublishable, [], 'stapling changes nothing about who may publish: this release run authorized its image');
  const arm = v.manifest!.arches.find((a) => a.arch === 'arm64')!;
  assert.equal(arm.dmgSha256, f.files.get(dmgName(CHECKOUT.version, 'arm64'))!.sha256, 'the manifest carries the stapled image');
  assert.equal(arm.appleAccepted?.signedDmgSha256, SIGNED('arm64'));
  assert.equal(arm.appleAccepted?.submission, '28f9e327-5b2b-4053-8f36-86abdda11460');
  const files = publicationFiles(v.manifest!, f.input.listing).map((x) => x.sha256);
  assert.ok(files.includes(arm.dmgSha256) && !files.includes(SIGNED('arm64')), 'the publication uploads the stapled image, never the unstapled one');
  assert.match(f.input.ledgerText, /notarized and stapled from [0-9a-f]{64}, Apple submission 28f9e327/);
});

test('artifact set: a stapled image is refused unless every link to the measured image holds', () => {
  const f = sealed('release', () => {}, true);
  const stapled = f.files.get(dmgName(CHECKOUT.version, 'x64'))!.sha256;
  const good = goodAcceptance('x64', stapled);
  const withFacts = (facts: Partial<AppleAcceptanceFacts>): string => problems({ ...f.input, acceptance: { ...f.input.acceptance, x64: { ...good, ...facts } } });
  assert.match(withFacts({ log: { ...good.log!, status: 'Invalid' } }), /x64 image says "Invalid", not Accepted/);
  assert.match(withFacts({ log: { ...good.log!, sha256: 'e'.repeat(64) } }), /x64 acceptance log is for another file than the signed image/);
  assert.match(withFacts({ log: { ...good.log!, issues: 2 } }), /lists 2 issue/);
  assert.match(withFacts({ log: null }), /x64 acceptance log could not be read/);
  assert.match(withFacts({ stapledCodeDirectoryHash: 'f'.repeat(40) }), /x64 stapled image is not the signed image with a ticket added/);
  assert.match(withFacts({ signedCodeDirectoryHash: null }), /code directory differs/);
  assert.match(withFacts({ stapleValidates: false }), /x64 image's staple does not validate/);
  assert.match(withFacts({ gatekeeperNotarized: false }), /Gatekeeper does not accept the x64 image as notarized/);
  assert.match(withFacts({ signedSha256: 'e'.repeat(64), log: { ...good.log!, sha256: 'e'.repeat(64) } }), /x64 image Apple accepted is not the one its run ledger measured/);
  assert.match(withFacts({ stapledSha256: SIGNED('x64') }), /x64 stapled image checked is not the one the set carries/);
  assert.match(withFacts({ logSha256: 'e'.repeat(64) }), /x64 acceptance is not the one the set was sealed with/);
  assert.match(withFacts({ log: { ...good.log!, jobId: '00000000-0000-0000-0000-000000000000' } }), /x64 acceptance is not the one the set was sealed with/);
  assert.match(problems({ ...f.input, acceptance: { arm64: f.input.acceptance!.arm64! } }), /x64 image is a stapled image, but its acceptance was not checked/);
  // Without the stapled record, the same set is held to the measured image as before: the stapled bytes are not it.
  const plain = sealed('release');
  assert.equal(problems(plain.input), '');
});

/** A notarization log as `notarytool log` writes it (invented ids and hashes), for one architecture's image. */
const APP_CD = { arm64: 'a'.repeat(40), x64: 'b'.repeat(40) };
const DMG_CD = { arm64: 'c'.repeat(40), x64: 'e'.repeat(40) };
const appleLog = (arch: ReleaseArch, edit: (j: Record<string, unknown>) => void = () => {}): Buffer => {
  const name = dmgName(CHECKOUT.version, arch);
  const machO = arch === 'x64' ? 'x86_64' : 'arm64';
  const j: Record<string, unknown> = {
    logFormatVersion: 1,
    jobId: arch === 'arm64' ? '28f9e327-5b2b-4053-8f36-86abdda11460' : '0b4eaf1a-4ba0-45ec-ad9b-f18d789be0de',
    status: 'Accepted',
    statusSummary: 'Ready for distribution',
    archiveFilename: name,
    sha256: SIGNED(arch),
    issues: null,
    ticketContents: [
      { path: `${name}/Renaski.app/Contents/Frameworks/Renaski Helper.app`, digestAlgorithm: 'SHA-256', cdhash: '1'.repeat(40), arch: machO },
      { path: `${name}/Renaski.app`, digestAlgorithm: 'SHA-256', cdhash: APP_CD[arch], arch: machO },
      { path: `${name}/Renaski.app/Contents/MacOS/Renaski`, digestAlgorithm: 'SHA-256', cdhash: APP_CD[arch], arch: machO },
      { path: name, digestAlgorithm: 'SHA-256', cdhash: DMG_CD[arch] },
    ],
  };
  edit(j);
  return Buffer.from(JSON.stringify(j));
};
/** What desktop-release.ts reads when the signed image was stapled in place: the ledger's digest and Apple's log stand for it. */
const byLog = (arch: ReleaseArch, stapledSha256: string, logBytes = appleLog(arch)): AppleAcceptanceFacts => {
  const log = parseAcceptanceLog(logBytes);
  return {
    stapledSha256,
    signedFrom: 'apple-log',
    signedSha256: SIGNED(arch),
    stapledCodeDirectoryHash: DMG_CD[arch],
    signedCodeDirectoryHash: log?.dmgCodeDirectoryHash ?? null,
    stapledAppCodeDirectoryHash: APP_CD[arch],
    log,
    logSha256: sha(logBytes.toString('utf8')),
    stapleValidates: true,
    gatekeeperNotarized: true,
  };
};

test('artifact set: Apple\'s log is read into the submission, the file it judged and the app of one architecture', () => {
  const log = parseAcceptanceLog(appleLog('arm64'))!;
  assert.equal(log.status, 'Accepted');
  assert.equal(log.sha256, SIGNED('arm64'));
  assert.equal(log.issues, 0);
  assert.equal(log.archiveFilename, dmgName(CHECKOUT.version, 'arm64'));
  assert.equal(log.dmgCodeDirectoryHash, DMG_CD.arm64);
  assert.equal(log.appArch, 'arm64');
  assert.equal(log.appCodeDirectoryHash, APP_CD.arm64);
  assert.equal(parseAcceptanceLog(Buffer.from('not json')), null);
  assert.equal(parseAcceptanceLog(Buffer.from('{"status":"Accepted"}')), null, 'no job id, no digest: not a log');
  // Two entries for the submitted file or the app: nothing is picked, so nothing can be proven.
  const twice = parseAcceptanceLog(appleLog('arm64', (j) => {
    const t = j.ticketContents as Record<string, unknown>[];
    t.push({ ...t[3] }, { ...t[1], arch: 'x86_64' });
  }))!;
  assert.equal(twice.dmgCodeDirectoryHash, null);
  assert.equal(twice.appArch, null);
  assert.equal(twice.appCodeDirectoryHash, null);
});

test('artifact set: a stapled image whose signed copy is gone stands on Apple\'s log, and only on every link of it', () => {
  const f = sealed('release', () => {}, true);
  const arm = f.files.get(dmgName(CHECKOUT.version, 'arm64'))!.sha256;
  const x64 = f.files.get(dmgName(CHECKOUT.version, 'x64'))!.sha256;
  const NAME = (a: ReleaseArch): string => dmgName(CHECKOUT.version, a);
  const judge = (arch: ReleaseArch, facts: AppleAcceptanceFacts): string => appleAcceptanceProblems(arch, facts, SIGNED(arch), NAME(arch)).join('|');
  // The good case, both architectures.
  assert.equal(judge('arm64', byLog('arm64', arm)), '');
  assert.equal(judge('x64', byLog('x64', x64)), '');
  // A wrong log: another file than the one the run measured.
  assert.match(judge('arm64', byLog('arm64', arm, appleLog('arm64', (j) => (j.sha256 = 'e'.repeat(64))))), /arm64 acceptance log is for another file than the signed image/);
  assert.match(judge('arm64', byLog('arm64', arm, appleLog('arm64', (j) => (j.status = 'Invalid')))), /says "Invalid", not Accepted/);
  assert.match(judge('arm64', byLog('arm64', arm, Buffer.from('{}'))), /arm64 acceptance log could not be read/);
  // The architectures swapped: x64's log given for the arm64 image.
  const swapped = judge('arm64', byLog('arm64', arm, appleLog('x64')));
  assert.match(swapped, /arm64 acceptance log is for another file than the signed image/);
  assert.match(swapped, /arm64 image is of "Renaski-[^"]+-x64\.dmg", not Renaski-[^ ]+-arm64\.dmg/);
  assert.match(swapped, /lists the app as "x86_64", not arm64/);
  // Even with the digest forged to match, the other architecture's log is refused by its name and its app.
  const forged = judge('arm64', byLog('arm64', arm, appleLog('x64', (j) => (j.sha256 = SIGNED('arm64')))));
  assert.match(forged, /is of "Renaski-[^"]+-x64\.dmg"/);
  assert.match(forged, /not arm64/);
  // The final image is checked on its own: its code directory, its app, its staple, Gatekeeper.
  assert.match(judge('arm64', { ...byLog('arm64', arm), stapledCodeDirectoryHash: 'f'.repeat(40) }), /code directory differs/);
  assert.match(judge('arm64', { ...byLog('arm64', arm), stapledAppCodeDirectoryHash: 'f'.repeat(40) }), /arm64 stapled image's app is not the app Apple's log lists/);
  assert.match(judge('arm64', { ...byLog('arm64', arm), stapledAppCodeDirectoryHash: null }), /app is not the app Apple's log lists/);
  assert.match(judge('arm64', { ...byLog('arm64', arm), stapleValidates: false }), /staple does not validate/);
  assert.match(judge('arm64', { ...byLog('arm64', arm), gatekeeperNotarized: false }), /Gatekeeper does not accept the arm64 image/);
  assert.match(judge('arm64', { ...byLog('arm64', arm), stapledSha256: SIGNED('arm64') }), /is the signed image itself, with no ticket/);
  // A log that does not name its file or its app proves nothing in this mode.
  assert.match(judge('arm64', byLog('arm64', arm, appleLog('arm64', (j) => delete j.archiveFilename))), /is of null, not/);
  assert.match(judge('arm64', byLog('arm64', arm, appleLog('arm64', (j) => (j.ticketContents = [])))), /code directory differs/);
  // The digest is the run ledger's: a log that matches some other digest is refused against it.
  assert.match(appleAcceptanceProblems('arm64', byLog('arm64', arm), 'e'.repeat(64), NAME('arm64')).join('|'), /not the one its run ledger measured/);
  // The whole set, sealed on log-only acceptance, checks clean, and the record carries the log's code directory.
  const set = sealed('release', () => {}, true);
  const acceptance = { arm64: byLog('arm64', arm), x64: byLog('x64', x64) };
  const sealedOnLog = { ...set.input, acceptance };
  const v = artifactSetProblems(sealedOnLog);
  // The fixture sealed its records with goodAcceptance; the check holds the set to the record it was sealed with.
  assert.match(v.problems.join('|'), /acceptance is not the one the set was sealed with/);
  assert.equal(appleAcceptedRecord(acceptance.arm64).codeDirectoryHash, DMG_CD.arm64);
  assert.equal(appleAcceptedRecord(acceptance.arm64).signedDmgSha256, SIGNED('arm64'));
});

test('artifact set: a stapled image does not make a run that did not authorize it publishable', () => {
  const f = sealed('engineering', () => {}, true);
  const v = artifactSetProblems(f.input);
  assert.deepEqual(v.problems, []);
  assert.ok(v.notPublishable.some((p) => /engineering mode, not a release/.test(p)));
});

test('artifact set: each image must be native to its own CPU, never one that only Rosetta can run', () => {
  const { input } = sealed();
  // The Intel build put in the arm64 slot: Apple Silicon would run it only under Rosetta.
  assert.match(problems({ ...input, architecture: { ...input.architecture, arm64: app(['x86_64']) } }), /arm64 image is not native arm64: Contents\/MacOS\/Renaski carries x86_64, not arm64/);
  assert.match(problems({ ...input, architecture: { ...input.architecture, x64: app(['arm64']) } }), /x64 image is not native x86_64: Contents\/MacOS\/Renaski carries arm64, not x86_64/);
  // A native executable with one Intel-only helper or framework inside is still not native.
  assert.match(problems({ ...input, architecture: { ...input.architecture, arm64: app(['arm64'], ['x86_64']) } }), /arm64 image is not native arm64: .*Electron Framework carries x86_64/);
  // A universal executable is not the per-architecture image the release names.
  assert.match(problems({ ...input, architecture: { ...input.architecture, x64: app(['arm64', 'x86_64']) } }), /x64 image's executable carries arm64, x86_64, not x86_64 alone/);
  // An app with no executable, or one that is not Mach-O, or an image that could not be read: never assumed native.
  assert.match(problems({ ...input, architecture: { ...input.architecture, x64: NATIVE.x64.filter((f) => f.path !== EXE) } }), /x64 image is not native x86_64: Contents\/MacOS\/Renaski is missing from the app/);
  assert.match(problems({ ...input, architecture: { ...input.architecture, arm64: app(null, ['arm64']) } }), /arm64 image is not native arm64: Contents\/MacOS\/Renaski is not a Mach-O file/);
  assert.match(problems({ ...input, architecture: { arm64: NATIVE.arm64 } }), /x64 image's app could not be read, so it is not shown to be native x86_64/);
  // Universal helpers that carry the slice are native; the two native images pass.
  assert.deepEqual(nativeArchProblems('arm64', app(['arm64'], ['arm64', 'x86_64'])), []);
  assert.deepEqual(nativeArchProblems('x64', NATIVE.x64), []);
});

test('artifact set: the Apple Silicon and Intel images are told apart by name and by metadata, and are not one file', () => {
  assert.equal(dmgName('9.9.9', 'arm64'), 'Renaski-9.9.9-arm64.dmg');
  assert.equal(dmgName('9.9.9', 'x64'), 'Renaski-9.9.9-x64.dmg');
  const { input } = sealed();
  const m = artifactSetProblems(input).manifest!;
  assert.deepEqual(m.artifacts.filter((a) => a.role === 'dmg').map((a) => [a.arch, a.name]), [['arm64', 'Renaski-9.9.9-arm64.dmg'], ['x64', 'Renaski-9.9.9-x64.dmg']]);
  assert.deepEqual(m.arches.map((r) => [r.arch, r.dmg]), [['arm64', 'Renaski-9.9.9-arm64.dmg'], ['x64', 'Renaski-9.9.9-x64.dmg']]);
  // An image missing from the set is named, and an image described as the other architecture is refused.
  const noX64 = sealed('release', (files) => files.delete(dmgName(CHECKOUT.version, 'x64'))).input;
  assert.match(problems(noX64), /Renaski-9\.9\.9-x64\.dmg \(dmg, x64\) is missing from the set/);
  const swapped = JSON.parse(input.manifestText) as { artifacts: { name: string; arch: string }[] };
  swapped.artifacts.find((a) => a.name === dmgName('9.9.9', 'x64'))!.arch = 'arm64';
  assert.match(problems({ ...input, manifestText: JSON.stringify(swapped) }), /Renaski-9\.9\.9-x64\.dmg is described as something else than the release needs/);
  // The same bytes published under both names: one of them is not native to its CPU.
  const same = sealed('release', (files) => files.set(dmgName(CHECKOUT.version, 'x64'), { ...files.get(dmgName(CHECKOUT.version, 'arm64'))!, name: dmgName(CHECKOUT.version, 'x64') })).input;
  assert.match(problems(same), /the arm64 and x64 images are the same file/);
});
