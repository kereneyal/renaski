import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { machoSlices } from './macho';

/*
 * A digest of the files of a native bundle that signing does not change (ADR
 * 1064, P3-0b): every regular file that is not a Mach-O, by relative path and
 * content. The Postgres bundle is checked against its vendor's archive before
 * the build re-signs its executables, and this is what still identifies it
 * afterwards; the record in `third-party/licenses/index.json` is bound to it.
 */

function head(abs: string): Buffer {
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(64);
    return buf.subarray(0, fs.readSync(fd, buf, 0, 64, 0));
  } finally {
    fs.closeSync(fd);
  }
}

export interface BundleDigest {
  sha256: string;
  files: number;
}

export function dataDigest(dir: string): BundleDigest {
  const lines: string[] = [];
  const visit = (abs: string, rel: string): void => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const next = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(next, r);
      else if (e.isFile() && machoSlices(head(next)) === null) lines.push(`${r}\0${createHash('sha256').update(fs.readFileSync(next)).digest('hex')}\n`);
    }
  };
  visit(dir, '');
  lines.sort();
  return { sha256: createHash('sha256').update(lines.join('')).digest('hex'), files: lines.length };
}
