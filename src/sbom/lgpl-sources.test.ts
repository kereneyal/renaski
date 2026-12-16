import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import {
  archiveFileName,
  archiveProblems,
  argProblems,
  codecFreeLibraryProblems,
  lgplRecordProblems,
  deterministicGzip,
  parseLgplSources,
  pinProblems,
  sha256Hex,
  sha256Sums,
  sortEntries,
  writeTar,
  type TarEntry,
} from './lgpl-sources';

const pinsText = fs.readFileSync(path.join(__dirname, '..', '..', 'third-party', 'lgpl-sources.json'), 'utf8');
const pins = parseLgplSources(pinsText);
const e = pins.ffmpeg.electron;
const goodPatches = e.patches.map((p) => ({ name: p.name, sha256: p.sha256 }));
const goodBuild = e.buildFiles.map((b) => ({ name: b.name, sha256: b.sha256 }));
const goodOrder = e.patches.map((p) => p.name.replace(/^patches\/ffmpeg\//, '')).join('\n') + '\n';
const goodArgs = 'import("//electron/build/args/all.gn")\nis_component_build = false\nis_component_ffmpeg = true\nffmpeg_branding = "Chromium"\nproprietary_codecs = false\n';

test('the pins file parses, and every digest in it is a sha256', () => {
  assert.equal(pins.ffmpeg.commit.length, 40);
  assert.equal(pins.ffmpeg.treeSha1.length, 40);
  assert.equal(e.patches.length, 5);
  assert.equal(e.buildFiles.length, 4);
  assert.match(pins.libiconv.sha256, /^[0-9a-f]{64}$/);
});

test('the pinned patches, order and build files match when they are as pinned', () => {
  assert.deepEqual(pinProblems(pins, { patchesOrder: goodOrder, patches: goodPatches, buildFiles: goodBuild }), []);
});

test('a missing patch is a problem', () => {
  const problems = pinProblems(pins, { patchesOrder: goodOrder, patches: goodPatches.slice(1), buildFiles: goodBuild });
  assert.ok(problems.some((p) => /missing patch patches\/ffmpeg\/link_with_loader_path\.patch/.test(p)));
});

test('a patch with another digest is a problem', () => {
  const bad = goodPatches.map((p, i) => (i === 2 ? { ...p, sha256: '0'.repeat(64) } : p));
  assert.ok(pinProblems(pins, { patchesOrder: goodOrder, patches: bad, buildFiles: goodBuild }).some((p) => /is 000000000000…/.test(p)));
});

test('a patch order that differs from the pins is a problem', () => {
  const reversed = goodOrder.split('\n').filter(Boolean).reverse().join('\n');
  assert.ok(pinProblems(pins, { patchesOrder: reversed, patches: goodPatches, buildFiles: goodBuild }).some((p) => /patch order/.test(p)));
});

test('a missing build file is a problem', () => {
  const problems = pinProblems(pins, { patchesOrder: goodOrder, patches: goodPatches, buildFiles: goodBuild.filter((b) => b.name !== 'build/args/ffmpeg.gn') });
  assert.ok(problems.some((p) => /missing build file build\/args\/ffmpeg\.gn/.test(p)));
});

test('the codec-free build arguments are required: proprietary codecs on, or a missing argument, is a problem', () => {
  assert.deepEqual(argProblems(pins, goodArgs), []);
  assert.ok(argProblems(pins, goodArgs.replace('proprietary_codecs = false', 'proprietary_codecs = true')).some((p) => /proprietary_codecs/.test(p)));
  assert.ok(argProblems(pins, goodArgs.replace('ffmpeg_branding = "Chromium"\n', '')).some((p) => /ffmpeg_branding .* absent/.test(p)));
});

test('the tar writer lists files in the order given, pads each to 512 bytes, and ends with two zero blocks', () => {
  const entries: TarEntry[] = [{ path: 'a/b.txt', mode: 0o644, data: Buffer.from('hello') }];
  const tar = writeTar(entries);
  assert.equal(tar.length % 512, 0);
  assert.equal(tar.subarray(tar.length - 1024).every((b) => b === 0), true);
  assert.equal(tar.subarray(0, 5).toString('utf8'), 'a/b.t'.slice(0, 5));
  assert.equal(tar.subarray(512, 517).toString('utf8'), 'hello');
});

test('the tar header carries a valid checksum and the mode, size and zero mtime', () => {
  const tar = writeTar([{ path: 'x', mode: 0o755, data: Buffer.from('12345') }]);
  const header = tar.subarray(0, 512);
  const stored = parseInt(header.subarray(148, 154).toString('ascii'), 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  assert.equal(stored, sum);
  assert.equal(parseInt(header.subarray(100, 107).toString('ascii'), 8), 0o755);
  assert.equal(parseInt(header.subarray(124, 135).toString('ascii'), 8), 5);
  assert.equal(parseInt(header.subarray(136, 147).toString('ascii'), 8), 0);
});

test('a tar refuses an absolute path, a parent path, a backslash and a duplicate', () => {
  const data = Buffer.from('x');
  assert.throws(() => writeTar([{ path: '/etc/x', mode: 0o644, data }]), /refused path/);
  assert.throws(() => writeTar([{ path: 'a/../b', mode: 0o644, data }]), /refused path/);
  assert.throws(() => writeTar([{ path: 'a\\b', mode: 0o644, data }]), /refused path/);
  assert.throws(() => writeTar([{ path: 'a', mode: 0o644, data }, { path: 'a', mode: 0o644, data }]), /duplicate path/);
});

test('a long path is split into the ustar prefix and a name that does not fit is refused', () => {
  const long = `${'d/'.repeat(60)}file.txt`;
  assert.ok(writeTar([{ path: long, mode: 0o644, data: Buffer.from('x') }]).length > 512);
  assert.throws(() => writeTar([{ path: 'n'.repeat(300), mode: 0o644, data: Buffer.from('x') }]), /too long/);
});

test('the same entries give the same bytes, whatever order they were listed in', () => {
  const a: TarEntry[] = [{ path: 'b', mode: 0o644, data: Buffer.from('2') }, { path: 'a', mode: 0o644, data: Buffer.from('1') }];
  const b = [...a].reverse();
  assert.equal(sha256Hex(writeTar(sortEntries(a))), sha256Hex(writeTar(sortEntries(b))));
});

test('the gzip carries no name, no time, and the unix OS byte, and round-trips', () => {
  const tar = writeTar([{ path: 'a', mode: 0o644, data: Buffer.from('hi') }]);
  const gz = deterministicGzip(zlib, tar);
  assert.deepEqual([...gz.subarray(0, 4)], [0x1f, 0x8b, 8, 0]);
  assert.deepEqual([...gz.subarray(4, 8)], [0, 0, 0, 0]);
  assert.equal(gz[9], 3);
  assert.equal(zlib.gunzipSync(gz).equals(tar), true);
});

test('SHA256SUMS is sorted and in the sha256sum format', () => {
  const text = sha256Sums([{ file: 'b.tar.gz', sha256: 'b'.repeat(64) }, { file: 'a.tar.gz', sha256: 'a'.repeat(64) }]);
  assert.equal(text, `${'a'.repeat(64)}  a.tar.gz\n${'b'.repeat(64)}  b.tar.gz\n`);
});

// The archive a run writes, and the other records that name the two libraries (legal-lgpl evidence).

const a = pins.ffmpeg.sourceArchive;
const written = { file: a.file, bytes: a.bytes, entries: a.entries, sha256: a.sha256, tarSha256: a.tarSha256 };

test('the FFmpeg source archive is pinned by name, size, entries and both digests, and is named for these pins', () => {
  assert.equal(a.file, archiveFileName(pins));
  assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.match(a.tarSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(archiveProblems(pins, written), []);
});

test('an archive that is not the pinned one is refused: another digest, tar, size, entry count or name', () => {
  const flip = (h: string) => (h[0] === '0' ? '1' : '0') + h.slice(1);
  assert.match(archiveProblems(pins, { ...written, sha256: flip(a.sha256) }).join('|'), /the archive is [0-9a-f]{12}…, pinned/);
  assert.match(archiveProblems(pins, { ...written, tarSha256: flip(a.tarSha256) }).join('|'), /the tar is/);
  assert.match(archiveProblems(pins, { ...written, bytes: a.bytes + 1 }).join('|'), /bytes, pinned/);
  assert.match(archiveProblems(pins, { ...written, entries: a.entries - 1 }).join('|'), /entries, pinned/);
  assert.match(archiveProblems(pins, { ...written, file: 'ffmpeg-other-source.tar.gz' }).join('|'), /is named ffmpeg-other-source/);
});

const repo = path.join(__dirname, '..', '..');
const indexText = fs.readFileSync(path.join(repo, 'third-party', 'licenses', 'index.json'), 'utf8');
const electronPin = (JSON.parse(fs.readFileSync(path.join(repo, 'desktop', 'package.json'), 'utf8')) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> });
const records = () => ({ electronPin: electronPin.devDependencies?.electron ?? electronPin.dependencies?.electron, index: JSON.parse(indexText) as Parameters<typeof lgplRecordProblems>[1]['index'] });
const entry = (r: ReturnType<typeof records>, id: string) => r.index.components.find((c) => c.id === id)!;

test('the pins, the Electron pin and the licence record name the same FFmpeg and libiconv', () => {
  assert.deepEqual(lgplRecordProblems(pins, records()), []);
});

test('a record that names another build than the pins is refused', () => {
  const at = (edit: (r: ReturnType<typeof records>) => void) => {
    const r = records();
    edit(r);
    return lgplRecordProblems(pins, r).join('|');
  };
  assert.match(at((r) => (r.electronPin = '45.6.2')), /the app is pinned to Electron 45\.6\.2/);
  assert.match(at((r) => (r.electronPin = undefined)), /pinned to Electron nothing/);
  assert.match(at((r) => (r.index.bindings.electron.version = '45.5.0')), /the licence record for Electron 45\.5\.0/);
  assert.match(at((r) => (r.index.bindings.electron.chromium = '156.0.8078.109')), /the licence record Chromium 156\.0\.8078\.109/);
  assert.match(at((r) => (entry(r, 'ffmpeg').version = 'git-2026-01-01-0000000000')), /licence record says FFmpeg git-2026-01-01/);
  assert.match(at((r) => (entry(r, 'ffmpeg').sourceRef = 'another commit')), /source is not commit/);
  assert.match(at((r) => (entry(r, 'ffmpeg').versionEvidence = 'the library says so')), /evidence does not name Chromium/);
  assert.match(at((r) => (entry(r, 'ffmpeg').correspondingSource = (entry(r, 'ffmpeg').correspondingSource ?? []).map((s) => s.replace('/v45.6.1/', '/v45.5.0/')))), /offers source of Electron 45\.5\.0/);
  assert.match(at((r) => (entry(r, 'ffmpeg').correspondingSource = [])), /does not offer the pinned FFmpeg commit/);
  assert.match(at((r) => (r.index.components = r.index.components.filter((c) => c.id !== 'ffmpeg'))), /no FFmpeg entry/);
  assert.match(at((r) => (entry(r, 'libiconv').version = '1.18')), /says libiconv 1\.18, the pins 1\.19/);
  assert.match(at((r) => (entry(r, 'libiconv').sourceRef = 'libiconv-1.19.tar.gz')), /libiconv archive digest/);
  assert.match(at((r) => (entry(r, 'libiconv').correspondingSource = [])), /does not offer https:\/\/ftp\.gnu\.org/);
  assert.match(at((r) => (r.index.components = r.index.components.filter((c) => c.id !== 'libiconv'))), /no libiconv entry/);
  assert.match(lgplRecordProblems({ ...pins, ffmpeg: { ...pins.ffmpeg, sourceArchive: { ...a, file: 'ffmpeg-x.tar.gz' } } }, records()).join('|'), /these pins make ffmpeg-git/);
});

/** A library as `codecFreeLibraryProblems` reads it: the pinned codec-free arm64 build unless a field says otherwise. */
const lib = (over: Partial<Parameters<typeof codecFreeLibraryProblems>[2]> = {}) => ({
  sha256: pins.ffmpeg.codecFreeBinary.arm64.dylibSha256,
  exported: '0000000000001000 S _ff_flac_decoder\n0000000000002000 S _ff_vorbis_decoder\n0000000000003000 S _ff_vp9_parser\n0000000000004000 T _avcodec_find_encoder',
  allSymbols: '0000000000001000 S _ff_flac_decoder\n                 U _memcpy',
  loads: ['@loader_path/libffmpeg.dylib', '/usr/lib/libSystem.B.dylib'],
  strings: `FFmpeg version ${pins.ffmpeg.version}\nlibavcodec license: LGPL version 2.1 or later\nlibavformat license: LGPL version 2.1 or later\nlibavutil license: LGPL version 2.1 or later`,
  ...over,
});

test('codec-free FFmpeg: the pinned build for the architecture, LGPL, without H.264, HEVC, AAC or an external codec library', () => {
  assert.deepEqual(codecFreeLibraryProblems(pins, 'arm64', lib()), []);
  assert.deepEqual(codecFreeLibraryProblems(pins, 'x64', lib({ sha256: pins.ffmpeg.codecFreeBinary.x64.dylibSha256 })), []);
  // The other architecture's file, or any other file, is not the pinned one.
  assert.match(codecFreeLibraryProblems(pins, 'x64', lib()).join('|'), /pinned codec-free build for x64/);
  assert.match(codecFreeLibraryProblems(pins, 'arm64', lib({ sha256: '0'.repeat(64) })).join('|'), /pinned codec-free build for arm64/);
});

test('codec-free FFmpeg: a codec the decision keeps out is refused, decoder, encoder or parser', () => {
  for (const s of ['_ff_h264_decoder', '_ff_aac_decoder', '_ff_hevc_decoder', '_ff_h264_parser', '_ff_aac_parser', '_ff_aac_encoder', '_ff_h264_videotoolbox_encoder', '_ff_aac_at_decoder']) {
    assert.match(codecFreeLibraryProblems(pins, 'arm64', lib({ exported: `${lib().exported}\n0000000000009000 S ${s}` })).join('|'), new RegExp(`exports ${s}`), s);
  }
});

test('codec-free FFmpeg: GPL, nonfree, an external codec library, another version or another dependency is refused', () => {
  const base = lib();
  const why = (over: Partial<typeof base>) => codecFreeLibraryProblems(pins, 'arm64', lib(over)).join('|');
  assert.match(why({ strings: base.strings.replace('libavcodec license: LGPL version 2.1 or later', 'libavcodec license: GPL version 2 or later') }), /does not say "libavcodec license: LGPL version 2\.1 or later".*GPL or nonfree/);
  assert.match(why({ strings: base.strings.replace('libavutil license: LGPL version 2.1 or later', 'libavutil license: nonfree and unredistributable') }), /GPL or nonfree/);
  assert.match(why({ strings: `${base.strings}\n--prefix=/x --enable-gpl --enable-libx264` }), /GPL or nonfree/);
  for (const s of ['_x264_encoder_open', '_x265_api_get', '_aacEncOpen_fdk_aac', '_WelsCreateDecoder_openh264', '_lame_init']) {
    assert.match(why({ allSymbols: `${base.allSymbols}\n                 U ${s}` }), /external codec library/, s);
  }
  assert.match(why({ strings: base.strings.replace(pins.ffmpeg.version, 'git-2025-01-01-0000000000') }), /says FFmpeg git-2025-01-01-0000000000, pinned/);
  assert.match(why({ strings: `${base.strings}\nFFmpeg version 7.1` }), /pinned/);
  assert.match(why({ loads: [...base.loads, '/opt/homebrew/lib/libx264.164.dylib'] }), /loads \/opt\/homebrew\/lib\/libx264/);
});
