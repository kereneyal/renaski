import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { evaluateLicense } from './licenses';
import { codecFreeStatement, componentId, lgplFindings, lgplNoticeProblems, RESIGN_CONSEQUENCE, RESIGN_STEPS, sourceArchivesFor, VERIFY_STEP, WORKING_COPY_STEP } from './lgpl-policy';
import { parseLgplSources } from './lgpl-sources';
import type { Component, Inventory } from './model';
import { buildNotices } from './notices';

// The LGPL libraries (legal-lgpl, P3-0b remediation §4): only reviewed ones ship, each with its source, its licence
// text and its pinned version, and the notices say so for the build they are written for.

const repo = path.resolve(__dirname, '..', '..');
const pins = parseLgplSources(fs.readFileSync(path.join(repo, 'third-party', 'lgpl-sources.json'), 'utf8'));

function component(ref: string, over: Partial<Component> = {}): Component {
  const [, name = ref, version = '1.0'] = /^(?:native|npm):([^@]+)@(.+)$/.exec(ref) ?? [];
  return {
    ref, type: 'library', name, version, purl: `pkg:generic/${name}@${version}`, arch: 'arm64', license: evaluateLicense('MIT'), supplier: 'someone', source: '',
    evidence: 'binary-string', licenseFiles: [], paths: [], binaries: [], resolution: 'exact', correspondingSource: [], fileCount: 1, notes: [], ...over,
  };
}

const LGPL = evaluateLicense('LGPL-2.1-or-later');
const ffmpeg = (over: Partial<Component> = {}) => component(`native:ffmpeg@${pins.ffmpeg.version}`, { name: 'FFmpeg (libffmpeg)', license: LGPL, licenseFiles: ['@third-party/licenses/ffmpeg.txt'], correspondingSource: [`https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/${pins.ffmpeg.commit}`, `https://github.com/electron/electron/tree/v${pins.ffmpeg.electron.version}/patches/ffmpeg`], ...over });
const iconv = (over: Partial<Component> = {}) => component(`native:libiconv@${pins.libiconv.version}`, { name: 'GNU libiconv', license: LGPL, licenseFiles: ['@third-party/licenses/libiconv.txt'], correspondingSource: [pins.libiconv.url], ...over });
const electron = (version = pins.ffmpeg.electron.version) => component(`native:electron@${version}`, { name: 'Electron', type: 'framework', licenseFiles: ['LICENSE'] });

const codes = (cs: Component[]) => lgplFindings(cs, pins).map((f) => `${f.code} ${f.component}`);

test('lgpl policy: the reviewed libraries at their pinned versions, with source and text, raise nothing', () => {
  assert.deepEqual(lgplFindings([ffmpeg(), iconv(), electron()], pins), []);
  assert.equal(componentId('native:ffmpeg@git-2026-08-25-e5441fe421'), 'ffmpeg');
  assert.equal(componentId('npm:some-lgpl@1.0.0'), 'npm:some-lgpl');
});

test('lgpl policy: an LGPL component nobody reviewed stops the build, native or npm, whatever its record says', () => {
  const libintl = component('native:libintl@0.26', { name: 'GNU gettext (libintl)', license: LGPL, licenseFiles: ['x'], correspondingSource: ['https://ftp.gnu.org/gnu/gettext/'] });
  const npm = component('npm:some-lgpl-package@2.0.0', { license: evaluateLicense('LGPL-3.0-only') });
  const found = codes([ffmpeg(), iconv(), libintl, npm]);
  assert.ok(found.includes('lgpl-unreviewed native:libintl@0.26'), found.join('|'));
  assert.ok(found.includes('lgpl-unreviewed npm:some-lgpl-package@2.0.0'), found.join('|'));
  assert.ok(lgplFindings([libintl]).every((f) => f.level === 'blocker'));
});

test('lgpl policy: a reviewed library without its corresponding source or its licence text stops the build', () => {
  assert.deepEqual(codes([ffmpeg({ correspondingSource: [] }), iconv()]), [`lgpl-source-missing native:ffmpeg@${pins.ffmpeg.version}`]);
  assert.deepEqual(codes([ffmpeg(), iconv({ licenseFiles: [] })]), [`lgpl-licence-missing native:libiconv@${pins.libiconv.version}`]);
});

test('lgpl policy: a library whose version is not the one the pinned source is for stops the build', () => {
  const other = component('native:ffmpeg@git-2027-01-01-0000000000', { name: 'FFmpeg (libffmpeg)', license: LGPL, licenseFiles: ['x'], correspondingSource: ['y'] });
  assert.deepEqual(codes([other, iconv()]), ['lgpl-version-unpinned native:ffmpeg@git-2027-01-01-0000000000']);
  assert.deepEqual(codes([ffmpeg(), iconv({ ref: 'native:libiconv@1.18', version: '1.18' })]), ['lgpl-version-unpinned native:libiconv@1.18']);
  assert.deepEqual(codes([ffmpeg(), iconv({ ref: 'native:libiconv@unknown', version: 'unknown', resolution: 'unresolved' })]), ['lgpl-version-unpinned native:libiconv@unknown']);
});

const inventory = (components: Component[]): Inventory => ({ arch: 'arm64', components, unclaimed: [], phantom: [], findings: [], fileCount: components.length });
const readText = (f: string) => (f.endsWith('ffmpeg.txt') || f.endsWith('libiconv.txt') ? 'GNU LESSER GENERAL PUBLIC LICENSE Version 2.1' : 'MIT');

test('lgpl notices: the generated notices hold every LGPL obligation for the build they describe', () => {
  const cs = [ffmpeg(), iconv(), electron()];
  const text = buildNotices(inventory(cs), readText).text;
  assert.deepEqual(lgplNoticeProblems(text, cs, pins.ffmpeg.electron.version), []);
  assert.ok(RESIGN_STEPS.every((c) => text.includes(c)) && text.includes(RESIGN_CONSEQUENCE) && text.includes(WORKING_COPY_STEP) && text.includes(VERIFY_STEP));
  assert.match(text, /libffmpeg\.dylib in Renaski\.app\/Contents\/Frameworks\/Electron Framework\.framework\/Versions\/A\/Libraries\//);
  assert.match(text, /libiconv\.2\.dylib in Renaski\.app\/Contents\/Resources\/app\/node_modules\/@embedded-postgres\/darwin-<arch>\/native\/lib\//);
});

test('lgpl notices: the Electron the FFmpeg notice names is the one in the package, never a version written by hand', () => {
  const cs = [ffmpeg(), iconv(), electron('46.0.0')];
  const text = buildNotices(inventory(cs), readText).text;
  assert.match(text, /Electron 46\.0\.0's codec-free build of FFmpeg/);
  assert.doesNotMatch(text, /Electron 45\.6\.1/);
  assert.deepEqual(lgplNoticeProblems(text, cs, '46.0.0'), []);
  // A notice for one build is refused for another.
  assert.match(lgplNoticeProblems(text, cs, '45.6.1').join('|'), /do not name Electron 45\.6\.1.*name Electron 46\.0\.0, and the package carries 45\.6\.1/);
  assert.match(lgplNoticeProblems(text, cs, undefined).join('|'), /Electron in the package is not known/);
});

test('lgpl notices: notices without the replacement steps, the re-signing, its cost, a source or a file are refused', () => {
  const cs = [ffmpeg(), iconv(), electron()];
  const text = buildNotices(inventory(cs), readText).text;
  const v = pins.ffmpeg.electron.version;
  const without = (s: string) => lgplNoticeProblems(text.replaceAll(s, ''), cs, v).join('|');
  assert.match(without('REPLACING AN LGPL LIBRARY'), /do not say how to replace an LGPL library/);
  assert.match(without('LGPL LIBRARIES AND THEIR SOURCE'), /no section on the LGPL libraries/);
  for (const step of RESIGN_STEPS) assert.match(without(step), /do not give the inside-out ad hoc re-signing/);
  assert.match(without(WORKING_COPY_STEP), /do not work on a copy of the application/);
  assert.match(without(VERIFY_STEP), /do not end with a strict verification/);
  assert.match(without(RESIGN_CONSEQUENCE), /Developer ID signature and the notarization are lost for good/);
  assert.match(without(pins.libiconv.url), /do not offer https:\/\/ftp\.gnu\.org\/gnu\/libiconv\/libiconv-1\.19\.tar\.gz as the source of GNU libiconv/);
  assert.match(without('libiconv.2.dylib'), /do not name .*libiconv\.2\.dylib/);
  // Nothing LGPL in the package: nothing to say.
  assert.deepEqual(lgplNoticeProblems('', [electron()], v), []);
});

test('lgpl notices: the source archives a release attaches are named exactly, with versions, upstream addresses and the releases page', () => {
  const sources = sourceArchivesFor(pins, 'https://github.com/kereneyal/renaski/releases');
  const cs = [ffmpeg(), iconv(), electron()];
  const text = buildNotices(inventory(cs), readText, undefined, sources).text;
  assert.deepEqual(lgplNoticeProblems(text, cs, pins.ffmpeg.electron.version, sources), []);
  assert.ok(text.includes(`- ${pins.ffmpeg.sourceArchive.file}: FFmpeg ${pins.ffmpeg.version}, from ${pins.ffmpeg.repository}/+/${pins.ffmpeg.commit}, with the patches and build files of Electron ${pins.ffmpeg.electron.version}`));
  assert.ok(text.includes(`- libiconv-1.19.tar.gz: GNU libiconv 1.19, from ${pins.libiconv.url}`));
  assert.ok(text.includes(`- libiconv-1.19.tar.gz.sig: GNU libiconv (upstream signature of the archive above) 1.19, from ${pins.libiconv.signatureUrl}`));
  assert.match(text, /attaches these files to its page under https:\/\/github\.com\/kereneyal\/renaski\/releases, beside the disk images, when it is published/);
  // The replacement steps are still there, and nothing says a release was already published.
  assert.ok(text.includes('REPLACING AN LGPL LIBRARY') && RESIGN_STEPS.every((c) => text.includes(c)));
  assert.doesNotMatch(text, /published with this release|was published|has been published/i);
});

test('lgpl notices: notices without the archive names, the releases page, or that claim a publication are refused', () => {
  const sources = sourceArchivesFor(pins, 'https://github.com/kereneyal/renaski/releases');
  const cs = [ffmpeg(), iconv(), electron()];
  const v = pins.ffmpeg.electron.version;
  // A build that did not record the names says so, and the check refuses it.
  const unnamed = buildNotices(inventory(cs), readText).text;
  assert.match(unnamed, /The names of the source archives are not recorded in this build/);
  assert.match(lgplNoticeProblems(unnamed, cs, v, sources).join('|'), /do not say where releases are published.*do not name ffmpeg-/);
  const text = buildNotices(inventory(cs), readText, undefined, sources).text;
  assert.match(lgplNoticeProblems(text.replace('libiconv-1.19.tar.gz.sig:', 'the signature:'), cs, v, sources).join('|'), /do not name libiconv-1\.19\.tar\.gz\.sig/);
  assert.match(lgplNoticeProblems(`${text}\nThe source archives were published with this release.`, cs, v, sources).join('|'), /which a build cannot know/);
  // Archives of another Electron's pins are another set of names.
  const other = sourceArchivesFor({ ...pins, ffmpeg: { ...pins.ffmpeg, sourceArchive: { ...pins.ffmpeg.sourceArchive, file: 'ffmpeg-git-2027-01-01-0000000000-electron-v46.0.0-source.tar.gz' } } }, sources.releasesUrl);
  assert.match(lgplNoticeProblems(text, cs, v, other).join('|'), /do not name ffmpeg-git-2027-01-01-0000000000-electron-v46\.0\.0-source\.tar\.gz/);
});

test('lgpl notices: no step signs with --deep, and notices that do are refused', () => {
  const cs = [ffmpeg(), iconv(), electron()];
  const text = buildNotices(inventory(cs), readText).text;
  for (const line of text.split('\n')) if (/codesign/.test(line) && /--deep/.test(line)) assert.doesNotMatch(line, /--sign/, line);
  assert.ok(text.includes(VERIFY_STEP), 'the one --deep left is the verification');
  const v = pins.ffmpeg.electron.version;
  assert.match(lgplNoticeProblems(`${text}\n3. Sign the application again: codesign --force --deep --sign - Renaski.app`, cs, v).join('|'), /the notices sign with --deep/);
  assert.match(lgplNoticeProblems(`${text}\ncodesign -f --deep -s - Renaski.app`, cs, v).join('|'), /the notices sign with --deep/);
  // The steps never promise the publisher's signature back.
  assert.doesNotMatch(text, /keeps? (?:its|the publisher's) Developer ID/i);
  assert.match(text, /Keeping the publisher's Developer ID after a replacement is not possible/);
  // The install name a replacement must carry is the library's own (Electron's link_with_loader_path patch), not the framework's @rpath reference.
  assert.match(text, /otool -D \(the same install name, @loader_path\/libffmpeg\.dylib in this build\)/);
});

test('lgpl notices: the notices say the FFmpeg is the codec-free build, and never describe the proprietary codecs', () => {
  const cs = [ffmpeg(), iconv(), electron()];
  const v = pins.ffmpeg.electron.version;
  const text = buildNotices(inventory(cs), readText).text;
  assert.ok(text.includes(codecFreeStatement(v)));
  assert.match(text, /no H\.264, HEVC or AAC decoder, encoder or parser/);
  assert.doesNotMatch(text, /proprietary codecs/);
  assert.match(lgplNoticeProblems(text.replace(codecFreeStatement(v), ''), cs, v).join('|'), /do not say the FFmpeg library is Electron 45\.6\.1's codec-free build/);
  const old = text.replace(codecFreeStatement(v), `The FFmpeg library in this package is the Chromium build of Electron ${v}, with the proprietary codecs (among them H.264 and AAC).`);
  assert.match(lgplNoticeProblems(old, cs, v).join('|'), /describe an FFmpeg with the proprietary codecs/);
  // Without FFmpeg in the package, nothing is said about it.
  assert.doesNotMatch(buildNotices(inventory([iconv(), electron()]), readText).text, /codec-free/);
});

test('lgpl notices: the recipient re-signing that starts (DR-LGPL P1-2): library validation opened only on the re-signed programs, never flags alone', () => {
  const cs = [ffmpeg(), iconv(), electron()];
  const v = pins.ffmpeg.electron.version;
  const text = buildNotices(inventory(cs), readText).text;
  assert.deepEqual(lgplNoticeProblems(text, cs, v), []);
  // Every program keeps the hardened runtime and gains only disable-library-validation; the library keeps its runtime.
  assert.match(text, /codesign --force --sign - --options runtime "Renaski-local\.app\/Contents\/Frameworks\/Electron Framework\.framework\/Versions\/A\/Libraries\/libffmpeg\.dylib"/);
  assert.match(text, /PlistBuddy -c "Add :com\.apple\.security\.cs\.disable-library-validation bool true" entitlements\.plist/);
  assert.match(text, /--options runtime --entitlements entitlements\.plist --preserve-metadata=identifier "<program>"/);
  assert.match(text, /different Team IDs/);
  // libiconv: the PostgreSQL program that loads it is re-signed too.
  assert.match(text, /native\/bin\/postgres\) as in step 7/);
  assert.match(lgplNoticeProblems(text.replaceAll('native/bin/postgres', 'native/bin/X'), cs, v).join('|'), /do not re-sign the PostgreSQL program/);
  // The earlier steps, which keep only the flags on the programs, end in a copy that stops at launch: refused.
  const old = `${text}\ncodesign --force --sign - --preserve-metadata=identifier,entitlements,flags Renaski-local.app\n`;
  assert.match(lgplNoticeProblems(old, cs, v).join('|'), /keeping only its flags, and such a copy does not start/);
  assert.doesNotMatch(text, /desktop:replace-ffmpeg/);
});
