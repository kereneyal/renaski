/*
 * The disk side of the architecture check (x64 fix): reads the first bytes of
 * every regular file under a packed app and says which CPU slices each Mach-O
 * file carries. Links are not followed; nothing is run; nothing is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { machoSlices, type Slice } from '../sbom/macho';
import { type ReadFile } from './architecture';

/** The bytes a Mach-O header can need: a universal file of eight slices is 8 + 8 × 32. */
const HEAD_BYTES = 264;

function headOf(file: string): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** The slices of one file, or null when it is not a Mach-O. */
export function slicesOf(file: string): Slice[] | null {
  return machoSlices(headOf(file));
}

/**
 * Every file under `root`, by its path relative to it. A symbolic link is judged by the file it names when that file lies
 * inside `root` (a framework's binary is a link into its Versions folder); a link that names anything outside it is not read.
 */
export function readTreeMachO(root: string): ReadFile[] {
  const realRoot = fs.realpathSync(root);
  const out: ReadFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push({ path: rel, slices: slicesOf(full) });
      else if (entry.isSymbolicLink()) {
        const target = fs.realpathSync(full);
        if (target.startsWith(realRoot + path.sep) && fs.statSync(target).isFile()) out.push({ path: rel, slices: slicesOf(target) });
      }
    }
  };
  walk(root);
  return out;
}
