import assert from 'node:assert/strict';
import { test } from 'node:test';
import { machoSlices } from './macho';

function fat(types: number[]): Buffer {
  const b = Buffer.alloc(8 + types.length * 20);
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(types.length, 4);
  types.forEach((t, i) => b.writeUInt32BE(t, 8 + i * 20));
  return b;
}

test('macho: a fat file lists its slices, sorted', () => {
  assert.deepEqual(machoSlices(fat([0x0100000c, 0x01000007])), ['arm64', 'x86_64']);
  assert.deepEqual(machoSlices(fat([0x01000007])), ['x86_64']);
});

test('macho: a thin 64-bit file names its one slice', () => {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(0x0100000c, 4);
  assert.deepEqual(machoSlices(b), ['arm64']);
});

test('macho: anything else, and a Java class that shares the fat magic, is not one', () => {
  assert.equal(machoSlices(Buffer.from('hello world, not a binary')), null);
  const klass = Buffer.alloc(8);
  klass.writeUInt32BE(0xcafebabe, 0);
  klass.writeUInt32BE(52, 4);
  assert.equal(machoSlices(klass), null);
  assert.equal(machoSlices(Buffer.alloc(3)), null);
});
