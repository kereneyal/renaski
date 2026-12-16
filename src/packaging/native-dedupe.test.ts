import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { planDedupe, type LibraryFile } from './native-dedupe';
import { DedupeError, askedNames, closureProblems, dedupeNativeBundle } from './native-dedupe-io';

const temps: string[] = [];
after(() => {
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
});

const f = (name: string, sha256: string, size = 100, mode = 0o644): LibraryFile => ({ name, sha256, size, mode });

test('dedupe plan: the most specific asked name stays real, other asked names become links, names nobody asks for go', () => {
  const plan = planDedupe([f('libz.dylib', 'a'), f('libz.1.dylib', 'a'), f('libz.1.4.dylib', 'a')], new Set(['libz.1.dylib', 'libz.1.4.dylib']));
  assert.deepEqual(plan.groups, [{ keep: 'libz.1.4.dylib', links: ['libz.1.dylib'], removed: ['libz.dylib'], bytes: 100 }]);
  assert.equal(plan.savedBytes, 200);
});

test('dedupe plan: with no name asked, one real file stays and the rest go', () => {
  const plan = planDedupe([f('libq.dylib', 'b'), f('libq.1.dylib', 'b')], new Set());
  assert.deepEqual(plan.groups[0], { keep: 'libq.1.dylib', links: [], removed: ['libq.dylib'], bytes: 100 });
});

test('dedupe plan: files that differ in bytes, size or mode are never grouped', () => {
  const plan = planDedupe([f('liba.dylib', 'a'), f('liba.1.dylib', 'b'), f('libb.dylib', 'c', 100, 0o644), f('libb.1.dylib', 'c', 100, 0o755), f('libc.dylib', 'd', 100), f('libc.1.dylib', 'd', 101)], new Set());
  assert.deepEqual(plan.groups, []);
  assert.equal(plan.savedBytes, 0);
});

// --- a small invented bundle ---------------------------------------------------

const LC_ID_DYLIB = 0xd;
const LC_LOAD_DYLIB = 0xc;
const LC_RPATH = 0x8000001c;
function cmd(kind: number, text: string, header: number): Buffer {
  const size = Math.ceil((header + text.length + 1) / 8) * 8;
  const b = Buffer.alloc(size);
  b.writeUInt32LE(kind, 0);
  b.writeUInt32LE(size, 4);
  b.writeUInt32LE(header, 8);
  b.write(text, header);
  return b;
}
function macho(id: string | null, loads: string[]): Buffer {
  const cmds = [...(id ? [cmd(LC_ID_DYLIB, id, 24)] : []), ...loads.map((n) => cmd(LC_LOAD_DYLIB, n, 24)), cmd(LC_RPATH, '@loader_path/../lib', 12)];
  const body = Buffer.concat(cmds);
  const h = Buffer.alloc(32);
  h.writeUInt32LE(0xfeedfacf, 0);
  h.writeUInt32LE(0x0100000c, 4);
  h.writeUInt32LE(cmds.length, 16);
  h.writeUInt32LE(body.length, 20);
  return Buffer.concat([h, body, Buffer.from('padding to give the library some size')]);
}

function bundle(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-dedupe-'));
  temps.push(root);
  const native = path.join(root, 'native');
  fs.mkdirSync(path.join(native, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(native, 'lib', 'postgresql'), { recursive: true });
  const z = macho('@rpath/libz.1.4.dylib', []);
  for (const n of ['libz.1.4.dylib', 'libz.1.dylib', 'libz.dylib']) fs.writeFileSync(path.join(native, 'lib', n), z, { mode: 0o755 });
  fs.writeFileSync(path.join(native, 'lib', 'libother.1.dylib'), macho('@rpath/libother.1.dylib', ['@rpath/libz.1.4.dylib']), { mode: 0o755 });
  fs.writeFileSync(path.join(native, 'bin', 'postgres'), macho(null, ['@rpath/libz.1.dylib', '@rpath/libother.1.dylib', '/usr/lib/libSystem.B.dylib']), { mode: 0o755 });
  fs.writeFileSync(path.join(native, 'lib', 'postgresql', 'ext.dylib'), macho('@rpath/ext.dylib', ['@rpath/libz.1.dylib']), { mode: 0o755 });
  return native;
}

test('dedupe io: what the programs ask for is read from the load commands', () => {
  assert.deepEqual([...askedNames(bundle())].sort(), ['libother.1.dylib', 'libz.1.4.dylib', 'libz.1.dylib']);
});

test('dedupe io: three copies become one file and a link, the bundle still loads, and a name nobody asks for is gone', () => {
  const native = bundle();
  const report = dedupeNativeBundle(native);
  const lib = path.join(native, 'lib');
  assert.equal(fs.lstatSync(path.join(lib, 'libz.1.4.dylib')).isFile(), true);
  assert.equal(fs.readlinkSync(path.join(lib, 'libz.1.dylib')), 'libz.1.4.dylib');
  assert.equal(fs.existsSync(path.join(lib, 'libz.dylib')), false);
  assert.deepEqual(report.linked, ['libz.1.dylib -> libz.1.4.dylib']);
  assert.deepEqual(report.removed, ['libz.dylib']);
  assert.ok(report.bytesAfter < report.bytesBefore);
  assert.deepEqual(closureProblems(native), []);
  assert.equal(fs.statSync(path.join(lib, 'libz.1.4.dylib')).mode & 0o777, 0o755, 'the real file keeps its mode');
});

test('dedupe io: a bundle that does not load to begin with is refused before anything changes', () => {
  const native = bundle();
  fs.rmSync(path.join(native, 'lib', 'libother.1.dylib'));
  assert.throws(() => dedupeNativeBundle(native), (e: unknown) => e instanceof DedupeError && /does not load before/.test(e.message));
  assert.equal(fs.existsSync(path.join(native, 'lib', 'libz.dylib')), true, 'nothing was removed');
});

test('dedupe io: a copy that changed between planning and replacing is refused', () => {
  const native = bundle();
  const lib = path.join(native, 'lib');
  // Same size and mode, one byte different: the plan puts it in a group of its own, so it is never replaced.
  const altered = fs.readFileSync(path.join(lib, 'libz.dylib'));
  altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 0xff;
  fs.writeFileSync(path.join(lib, 'libz.dylib'), altered, { mode: 0o755 });
  const report = dedupeNativeBundle(native);
  assert.equal(fs.lstatSync(path.join(lib, 'libz.dylib')).isFile(), true, 'a file that is not identical stays');
  assert.deepEqual(report.removed, []);
});

test('dedupe io: a link that leaves the bundle or is not a plain name is a problem', () => {
  const native = bundle();
  fs.symlinkSync('../../elsewhere.dylib', path.join(native, 'lib', 'libbad.dylib'));
  assert.ok(closureProblems(native).some((p) => /libbad\.dylib/.test(p)));
});

test('dedupe io: a name the bundle never had is tolerated only if it is on the known list, and the rest of the check stays strict', () => {
  const native = bundle();
  fs.writeFileSync(path.join(native, 'lib', 'postgresql', 'pgxml.dylib'), macho('@rpath/pgxml.dylib', ['@rpath/libxslt.1.dylib']), { mode: 0o755 });
  assert.deepEqual(closureProblems(native), []);
  fs.writeFileSync(path.join(native, 'lib', 'postgresql', 'other.dylib'), macho('@rpath/other.dylib', ['@rpath/libnotthere.1.dylib']), { mode: 0o755 });
  assert.ok(closureProblems(native).some((p) => /libnotthere\.1\.dylib/.test(p)));
});
