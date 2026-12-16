import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { selectPayload, type PayloadCandidate, type PayloadOrigin, type PayloadSelection } from './allowlist';
import { forbiddenPath } from './rules';

/*
 * The staging I/O (ADR 1064), shared by `npm run package:stage` and the
 * desktop build: a clean checkout is verified, its tracked and built files
 * and an installed `node_modules/` listed as candidates, the allowlist picks,
 * and only what it picks is copied. Nothing here decides what may ship:
 * `allowlist.ts` and `rules.ts` do.
 */

/** A refusal with a reason a person can act on; the stage scripts exit 2 on it. */
export class Refusal extends Error {}

/**
 * What a clean checkout may hold that git does not track: installs and builds, nothing else. The generated Prisma
 * client (ADR 1071) is build output too: `npm run build` makes it afresh from the tracked schema before compiling.
 */
const EXPECTED_IGNORED = new Set(['node_modules/', 'dist/', 'src/generated/', 'desktop/node_modules/', 'desktop/dist/']);

export function git(source: string, args: string[]): string {
  return execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** The checkout's HEAD, once it is the root of a git checkout, at `commit` when one is named, and clean. */
export function assertClean(source: string, commit: string | undefined, opts: { requireBuild?: boolean } = {}): string {
  const top = path.resolve(git(source, ['rev-parse', '--show-toplevel']).trim());
  if (top !== fs.realpathSync(source)) throw new Refusal('--source must be the root of a git checkout');
  const head = git(source, ['rev-parse', 'HEAD']).trim();
  if (commit && head !== commit) throw new Refusal(`HEAD is ${head}, not the --commit given`);
  const status = git(source, ['status', '--porcelain=v1', '--ignored=traditional', '--untracked-files=normal', '-z']).split('\0').filter(Boolean);
  const unexpected = status.filter((line) => !(line.startsWith('!! ') && EXPECTED_IGNORED.has(line.slice(3))));
  if (unexpected.length > 0) {
    // Counted, not listed: in a live checkout the names themselves can be private.
    throw new Refusal(`the checkout is not clean: ${unexpected.length} modified, untracked or ignored path(s) besides node_modules/, dist/, src/generated/ and desktop/'s. Stage from a fresh clone.`);
  }
  if (opts.requireBuild !== false && !fs.existsSync(path.join(source, 'dist'))) throw new Refusal('dist/ is missing: run npm run build in the checkout first');
  return head;
}

/** Every file and link under `root/dir`, as candidates named relative to `prefix` (default: the same `dir`). */
function walkCandidates(root: string, dir: string, origin: PayloadOrigin, prefix: string = dir): PayloadCandidate[] {
  const out: PayloadCandidate[] = [];
  const visit = (rel: string): void => {
    for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
      const child = `${rel}/${name}`;
      const stat = fs.lstatSync(path.join(root, child));
      const named = `${prefix}${child.slice(dir.length)}`;
      if (stat.isSymbolicLink()) out.push({ path: named, origin, link: fs.readlinkSync(path.join(root, child)) });
      else if (stat.isDirectory()) visit(child);
      else out.push({ path: named, origin });
    }
  };
  visit(dir);
  return out;
}

export interface Sources {
  /** The clean checkout: tracked files and what `npm run build` wrote. */
  checkout: string;
  /** A folder holding the installed production `node_modules/`, when the payload carries one. */
  install?: string;
}

/** Every candidate the allowlist may pick from: tracked files, the builds, and the installed dependencies. */
function candidatesOf(src: Sources): PayloadCandidate[] {
  const tracked = git(src.checkout, ['ls-files', '-z']).split('\0').filter(Boolean);
  const out: PayloadCandidate[] = tracked.map((p) => ({ path: p, origin: 'git' as const }));
  out.push(...walkCandidates(src.checkout, 'dist', 'build'));
  if (fs.existsSync(path.join(src.checkout, 'desktop', 'dist'))) out.push(...walkCandidates(src.checkout, 'desktop/dist', 'build'));
  if (src.install) out.push(...walkCandidates(src.install, 'node_modules', 'install'));
  return out;
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** The folder a candidate's origin is read from. */
function rootFor(origin: PayloadOrigin, src: Sources): string {
  return origin === 'install' ? src.install! : src.checkout;
}

/**
 * Picks the payload and copies it, refusing — nothing copied beyond what was
 * checked — on a path from the wrong place, a forbidden one, a link that does
 * not stay inside its own folder, or a link outside the installed dependencies.
 */
export function stagePayload(src: Sources, out: string): PayloadSelection {
  const candidates = candidatesOf(src);
  const origins = new Map(candidates.map((c) => [c.path, c.origin]));
  const selection = selectPayload(candidates);
  if (selection.wrongOrigin.length > 0) throw new Refusal(`${selection.wrongOrigin.length} allowed path(s) came from the wrong place, e.g. ${selection.wrongOrigin[0]}`);

  for (const rel of selection.included) {
    const link = selection.includedLinks.get(rel);
    if (link !== undefined) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), link));
      if (path.posix.isAbsolute(link) || resolved.startsWith('..') || !resolved.startsWith('node_modules/')) throw new Refusal(`${rel} is a link that leaves the installed dependencies`);
      const target = selection.included.includes(resolved) || fs.existsSync(path.join(src.install!, resolved));
      if (!target) throw new Refusal(`${rel} is a link to nothing`);
      const forbidden = forbiddenPath(rel);
      if (forbidden) throw new Refusal(`${rel}: ${forbidden}`);
      continue;
    }
    const abs = path.join(rootFor(origins.get(rel)!, src), rel);
    const forbidden = forbiddenPath(rel, sha256(fs.readFileSync(abs)));
    if (forbidden) throw new Refusal(`${rel}: ${forbidden}`);
  }
  for (const rel of selection.included) {
    const target = path.join(out, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const link = selection.includedLinks.get(rel);
    if (link !== undefined) fs.symlinkSync(link, target);
    else fs.copyFileSync(path.join(rootFor(origins.get(rel)!, src), rel), target);
  }
  return selection;
}
