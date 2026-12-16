import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/*
 * The digest of an artifact on disk (ADR 1064, P3-M1b1): a file's SHA-256, or a
 * folder's over every entry by relative path, kind, executable bit and content
 * (a link by its target). Anything that changes a byte, a mode's executable bit,
 * a link or the set of files changes it; Finder's `.DS_Store` is the one entry
 * ignored. Reads only.
 */

export function treeDigest(root: string): string {
  const st = fs.lstatSync(root);
  if (st.isFile()) return createHash('sha256').update(fs.readFileSync(root)).digest('hex');
  const lines: string[] = [];
  const visit = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === '.DS_Store') continue;
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) lines.push(`l ${r} ${fs.readlinkSync(abs)}`);
      else if (e.isDirectory()) {
        lines.push(`d ${r}`);
        visit(abs, r);
      } else if (e.isFile()) lines.push(`f ${r} ${fs.statSync(abs).mode & 0o111 ? 'x' : '-'} ${createHash('sha256').update(fs.readFileSync(abs)).digest('hex')}`);
    }
  };
  visit(root, '');
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
