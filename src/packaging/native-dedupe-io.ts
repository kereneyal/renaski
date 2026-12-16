import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readMachO, relocatableName } from './macho-deps';
import { planDedupe, type LibraryFile } from './native-dedupe';

/*
 * Applies the plan to a package's `native/` folder (ADR 1064, P3-M1a) and
 * proves it: every file is hashed twice, before it is replaced and again just
 * before it is removed; afterwards every library any Mach-O of the bundle asks
 * for by a relocatable name still resolves to a real file inside the bundle,
 * and every link is relative and ends inside it. Anything else throws and the
 * build stops: a bundle that cannot be shown to load is not a smaller bundle.
 */

export class DedupeError extends Error {}

/**
 * Libraries a Mach-O of the bundle asks for that the bundle never contained, found on the 16.14 and 16.16 bundles
 * alike: the contrib `xml2` extension (`pgxml.dylib`) asks for libxslt, which EDB's archive does not ship, so that
 * extension cannot be created; Renaski never creates it. Naming them here keeps the check strict about everything
 * else: a name not on this list that does not resolve is a problem.
 */
const KNOWN_UNLOADABLE: ReadonlySet<string> = new Set(['libxslt.1.dylib']);

export interface DedupeReport {
  filesBefore: number;
  bytesBefore: number;
  bytesAfter: number;
  groups: number;
  linked: string[];
  removed: string[];
  asked: number;
}

const sha = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function machOFiles(native: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(f);
      else if (e.isFile()) out.push(f);
    }
  };
  for (const sub of ['bin', 'lib']) if (fs.existsSync(path.join(native, sub))) visit(path.join(native, sub));
  return out;
}

/** Every `@rpath/<name>` (and `@loader_path` or `@executable_path` name, by its last part) any Mach-O of the bundle asks for. */
export function askedNames(native: string): Set<string> {
  const asked = new Set<string>();
  for (const file of machOFiles(native)) {
    const slices = readMachO(fs.readFileSync(file));
    if (!slices) continue;
    for (const s of slices) {
      for (const d of s.dependencies) {
        const r = relocatableName(d.name);
        if (r) asked.add(path.posix.basename(r.rest));
      }
    }
  }
  return asked;
}

function bytesIn(native: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const visit = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(f);
      else if (e.isFile()) {
        files += 1;
        bytes += fs.statSync(f).size;
      }
    }
  };
  visit(native);
  return { files, bytes };
}

/** What is wrong with the library folder of a bundle: a name asked for that does not resolve inside it, a link that leaves it or is not relative. Empty when it loads. */
export function closureProblems(native: string, allowMissing: ReadonlySet<string> = KNOWN_UNLOADABLE): string[] {
  const problems: string[] = [];
  const lib = path.join(native, 'lib');
  const root = fs.realpathSync(native);
  for (const e of fs.readdirSync(lib, { withFileTypes: true })) {
    if (!e.isSymbolicLink()) continue;
    const target = fs.readlinkSync(path.join(lib, e.name));
    if (path.isAbsolute(target) || target.includes('/')) problems.push(`lib/${e.name}: link target "${target}" is not a plain sibling name`);
    let real: string;
    try {
      real = fs.realpathSync(path.join(lib, e.name));
    } catch {
      problems.push(`lib/${e.name}: link to nothing`);
      continue;
    }
    if (!real.startsWith(`${root}${path.sep}`) || !fs.statSync(real).isFile()) problems.push(`lib/${e.name}: does not end on a file inside the bundle`);
  }
  for (const name of askedNames(native)) {
    if (allowMissing.has(name) && !fs.existsSync(path.join(lib, name))) continue;
    const f = path.join(lib, name);
    let ok = false;
    try {
      ok = fs.statSync(f).isFile() && fs.realpathSync(f).startsWith(`${root}${path.sep}`);
    } catch {
      ok = false;
    }
    if (!ok) problems.push(`@rpath/${name} is asked for and does not resolve to a file inside the bundle`);
  }
  return problems;
}

export function dedupeNativeBundle(native: string): DedupeReport {
  const lib = path.join(native, 'lib');
  const before = bytesIn(native);
  const preexisting = closureProblems(native);
  if (preexisting.length > 0) throw new DedupeError(`the bundle does not load before anything is changed: ${preexisting[0]}`);
  const asked = askedNames(native);
  const files: LibraryFile[] = fs
    .readdirSync(lib, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.dylib'))
    .map((e) => {
      const f = path.join(lib, e.name);
      const st = fs.statSync(f);
      return { name: e.name, sha256: sha(f), size: st.size, mode: st.mode & 0o777 };
    });
  const plan = planDedupe(files, asked);
  const linked: string[] = [];
  const removed: string[] = [];
  for (const g of plan.groups) {
    const keep = path.join(lib, g.keep);
    const want = files.find((x) => x.name === g.keep)!;
    for (const name of [...g.links, ...g.removed]) {
      const f = path.join(lib, name);
      // Identity is checked again, on the bytes now on disk, at the moment before the file goes.
      if (fs.lstatSync(f).isSymbolicLink() || sha(f) !== want.sha256 || fs.statSync(f).size !== want.size || (fs.statSync(f).mode & 0o777) !== want.mode) {
        throw new DedupeError(`lib/${name} is not byte-identical to lib/${g.keep}: nothing was replaced`);
      }
      fs.rmSync(f);
      if (g.links.includes(name)) {
        fs.symlinkSync(g.keep, f);
        linked.push(`${name} -> ${g.keep}`);
      } else removed.push(name);
    }
    if (sha(keep) !== want.sha256) throw new DedupeError(`lib/${g.keep} changed while its copies were replaced`);
  }
  const problems = closureProblems(native);
  if (problems.length > 0) throw new DedupeError(`the bundle no longer loads: ${problems[0]}`);
  const after = bytesIn(native);
  return { filesBefore: before.files, bytesBefore: before.bytes, bytesAfter: after.bytes, groups: plan.groups.length, linked: linked.sort(), removed: removed.sort(), asked: asked.size };
}
