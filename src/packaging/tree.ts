import fs from 'node:fs';
import path from 'node:path';
import { MAX_FILE_BYTES, type Finding, type PackageFile, type PackageLink } from './scan';

/*
 * Reads a folder into what the gate scans (ADR 1064): every regular file with
 * its bytes, every link as a link, and a finding for whatever it cannot read.
 * The one place the gate touches a file system, so tests can build a tree and
 * attack it.
 *
 * A link is allowed only when it is the kind a framework or a package needs
 * and nothing can use to leave the tree: a relative target that, followed all
 * the way, ends on something inside the scanned root. An absolute target, a
 * target that climbs out, and a link to nothing are findings; the one absolute
 * link a disk image carries (`Applications`) is allowed by name and target,
 * exactly. A link is never followed while walking, so none can make the walk
 * read outside the root or loop; its target is read at its own path.
 */

export interface TreeResult {
  files: PackageFile[];
  links: PackageLink[];
  problems: Finding[];
}

/** An absolute link allowed on purpose: `{ path: 'Applications', target: '/Applications' }`, matched whole. */
export interface AllowedLink {
  path: string;
  target: string;
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function readTree(rootArg: string, allowedLinks: readonly AllowedLink[] = []): TreeResult {
  const files: PackageFile[] = [];
  const links: PackageLink[] = [];
  const problems: Finding[] = [];
  const top = fs.lstatSync(rootArg);
  const single = !top.isDirectory();
  const root = single ? path.dirname(path.resolve(rootArg)) : fs.realpathSync(rootArg);

  const visit = (abs: string, rel: string): void => {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      problems.push({ path: rel, line: 0, rule: 'cannot inspect: the file system did not answer' });
      return;
    }
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(abs);
      links.push({ path: rel, target });
      if (path.isAbsolute(target)) {
        if (!allowedLinks.some((a) => a.path === rel && a.target === target)) problems.push({ path: rel, line: 0, rule: 'link with an absolute target' });
        return;
      }
      let real: string;
      try {
        real = fs.realpathSync(abs);
      } catch {
        problems.push({ path: rel, line: 0, rule: 'link to nothing' });
        return;
      }
      if (!inside(root, real)) problems.push({ path: rel, line: 0, rule: 'link that leaves the scanned folder' });
      return;
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(abs).sort()) visit(path.join(abs, name), rel ? `${rel}/${name}` : name);
    } else if (!stat.isFile()) {
      problems.push({ path: rel, line: 0, rule: 'not a regular file' });
    } else if (stat.size > MAX_FILE_BYTES) {
      problems.push({ path: rel, line: 0, rule: 'cannot inspect: file too large' });
    } else {
      files.push({ path: rel, data: fs.readFileSync(abs) });
    }
  };
  if (single) visit(path.resolve(rootArg), path.basename(rootArg));
  else visit(root, '');
  return { files, links, problems };
}
