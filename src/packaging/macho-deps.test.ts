import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMachO, relocatableName } from './macho-deps';

const LC_ID_DYLIB = 0xd;
const LC_LOAD_DYLIB = 0xc;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_RPATH = 0x8000001c;

function dylibCmd(cmd: number, name: string): Buffer {
  const size = Math.ceil((24 + name.length + 1) / 8) * 8;
  const b = Buffer.alloc(size);
  b.writeUInt32LE(cmd, 0);
  b.writeUInt32LE(size, 4);
  b.writeUInt32LE(24, 8);
  b.write(name, 24);
  return b;
}
function rpathCmd(path: string): Buffer {
  const size = Math.ceil((12 + path.length + 1) / 8) * 8;
  const b = Buffer.alloc(size);
  b.writeUInt32LE(LC_RPATH, 0);
  b.writeUInt32LE(size, 4);
  b.writeUInt32LE(12, 8);
  b.write(path, 12);
  return b;
}
function thin(cputype: number, cmds: Buffer[]): Buffer {
  const body = Buffer.concat(cmds);
  const h = Buffer.alloc(32);
  h.writeUInt32LE(0xfeedfacf, 0);
  h.writeUInt32LE(cputype, 4);
  h.writeUInt32LE(cmds.length, 16);
  h.writeUInt32LE(body.length, 20);
  return Buffer.concat([h, body]);
}
function fat(slices: Buffer[], types: number[]): Buffer {
  const head = Buffer.alloc(8 + slices.length * 20);
  head.writeUInt32BE(0xcafebabe, 0);
  head.writeUInt32BE(slices.length, 4);
  let offset = Math.ceil(head.length / 16) * 16;
  const parts: Buffer[] = [head, Buffer.alloc(offset - head.length)];
  slices.forEach((s, i) => {
    head.writeUInt32BE(types[i]!, 8 + i * 20);
    head.writeUInt32BE(offset, 8 + i * 20 + 8);
    head.writeUInt32BE(s.length, 8 + i * 20 + 12);
    parts.push(s);
    offset += s.length;
  });
  return Buffer.concat(parts);
}

test('macho deps: a thin library says its install name, what it loads and its run paths', () => {
  const file = thin(0x0100000c, [dylibCmd(LC_ID_DYLIB, '@rpath/libx.1.dylib'), dylibCmd(LC_LOAD_DYLIB, '@rpath/liby.dylib'), dylibCmd(LC_LOAD_WEAK_DYLIB, '/usr/lib/libz.1.dylib'), rpathCmd('@loader_path/../lib')]);
  const [s] = readMachO(file)!;
  assert.equal(s!.arch, 'arm64');
  assert.equal(s!.installName, '@rpath/libx.1.dylib');
  assert.deepEqual(s!.dependencies, [{ name: '@rpath/liby.dylib', kind: 'load' }, { name: '/usr/lib/libz.1.dylib', kind: 'weak' }]);
  assert.deepEqual(s!.rpaths, ['@loader_path/../lib']);
});

test('macho deps: every slice of a fat file is read on its own', () => {
  const a = thin(0x0100000c, [dylibCmd(LC_LOAD_DYLIB, '@rpath/a.dylib')]);
  const x = thin(0x01000007, [dylibCmd(LC_LOAD_DYLIB, '@rpath/x.dylib')]);
  const slices = readMachO(fat([a, x], [0x0100000c, 0x01000007]))!;
  assert.deepEqual(slices.map((s) => [s.arch, s.dependencies[0]!.name]), [['arm64', '@rpath/a.dylib'], ['x86_64', '@rpath/x.dylib']]);
});

test('macho deps: truncated, inconsistent and foreign bytes are null, never a guess', () => {
  const ok = thin(0x0100000c, [dylibCmd(LC_LOAD_DYLIB, '@rpath/a.dylib')]);
  assert.equal(readMachO(ok.subarray(0, ok.length - 10)), null);
  assert.equal(readMachO(Buffer.from('#!/bin/sh\necho hi\n')), null);
  const lying = Buffer.from(ok);
  lying.writeUInt32LE(9999, 16);
  assert.equal(readMachO(lying), null);
  assert.equal(readMachO(Buffer.alloc(3)), null);
});

test('macho deps: relocatable names are told from absolute ones', () => {
  assert.deepEqual(relocatableName('@rpath/libz.1.dylib'), { kind: '@rpath', rest: 'libz.1.dylib' });
  assert.deepEqual(relocatableName('@loader_path/../lib/libq.dylib'), { kind: '@loader_path', rest: '../lib/libq.dylib' });
  assert.equal(relocatableName('/usr/lib/libSystem.B.dylib'), null);
});
