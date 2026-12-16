import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTreeMachO } from './architecture-io';

// A thin 64-bit Mach-O header: magic, then the CPU type, little-endian (only the first eight bytes are read).
function thin(cpu: 'arm64' | 'x86_64'): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu === 'arm64' ? 0x0100000c : 0x01000007, 4);
  return b;
}

test('a file is read by its CPU; a link inside the app is judged by its target; a link outside is not read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-io-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-out-'));
  try {
    const app = path.join(root, 'Renaski.app');
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents', 'Frameworks', 'F.framework', 'Versions', 'A'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'Renaski'), thin('x86_64'));
    fs.writeFileSync(path.join(app, 'Contents', 'Frameworks', 'F.framework', 'Versions', 'A', 'F'), thin('x86_64'));
    fs.symlinkSync('Versions/A/F', path.join(app, 'Contents', 'Frameworks', 'F.framework', 'F'));
    fs.writeFileSync(path.join(app, 'Contents', 'readme.txt'), 'plain text');
    fs.writeFileSync(path.join(outside, 'other'), thin('arm64'));
    fs.symlinkSync(path.join(outside, 'other'), path.join(app, 'Contents', 'escape'));

    const files = readTreeMachO(app);
    const byPath = new Map(files.map((f) => [f.path, f.slices]));
    assert.deepEqual(byPath.get(path.join('Contents', 'MacOS', 'Renaski')), ['x86_64']);
    assert.deepEqual(byPath.get(path.join('Contents', 'Frameworks', 'F.framework', 'F')), ['x86_64']);
    assert.equal(byPath.get(path.join('Contents', 'readme.txt')), null);
    assert.equal(byPath.has(path.join('Contents', 'escape')), false, 'a link outside the app is not read');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
