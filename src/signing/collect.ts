import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readMachOFrom, type MachOSlice } from '../packaging/macho-deps';
import { parseCodesignDetails, parseEntitlements } from './details';
import { isBundleFolder } from './plan';
import type { ClosureFile } from './closure';
import type { FileFacts } from './verify';

/*
 * Reads a built .app for the signing checks (ADR 1064, P3-M1a): the one place
 * that touches the file system and runs `codesign`. Native files are found by
 * their bytes, never by their name; links are never followed while walking.
 * Everything it cannot read becomes a fact the checks treat as a failure.
 */

export interface Collected {
  machO: { path: string; slices: MachOSlice[] }[];
  bundles: string[];
  /** Mach-O files whose headers were unreadable (truncated or inconsistent). */
  unreadable: string[];
  links: { path: string; target: string }[];
  fileCount: number;
}

export function walkApp(app: string): Collected {
  const out: Collected = { machO: [], bundles: [], unreadable: [], links: [], fileCount: 0 };
  const visit = (abs: string, rel: string): void => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const next = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        out.links.push({ path: r, target: fs.readlinkSync(next) });
      } else if (e.isDirectory()) {
        if (isBundleFolder(e.name)) out.bundles.push(r);
        visit(next, r);
      } else if (e.isFile()) {
        out.fileCount += 1;
        const size = fs.statSync(next).size;
        if (size < 8) continue;
        const fd = fs.openSync(next, 'r');
        try {
          const magic = Buffer.alloc(4);
          fs.readSync(fd, magic, 0, 4, 0);
          const be = magic.readUInt32BE(0);
          const le = magic.readUInt32LE(0);
          if (be !== 0xcafebabe && be !== 0xcafebabf && le !== 0xfeedfacf) continue;
          const slices = readMachOFrom((offset, length) => {
            const buf = Buffer.alloc(length);
            const n = fs.readSync(fd, buf, 0, length, offset);
            return buf.subarray(0, n);
          }, size);
          if (slices) out.machO.push({ path: r, slices });
          else out.unreadable.push(r);
        } finally {
          fs.closeSync(fd);
        }
      }
    }
  };
  visit(app, '');
  out.machO.sort((a, b) => (a.path < b.path ? -1 : 1));
  out.bundles.sort();
  return out;
}

function codesign(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('codesign', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export function factsFor(app: string, rel: string, kind: 'file' | 'bundle'): FileFacts {
  const target = rel === '' ? app : path.join(app, rel);
  const verify = codesign(['--verify', '--strict', target]);
  const details = codesign(['-dvv', target]);
  const ent = codesign(['-d', '--xml', '--entitlements', '-', target]);
  return {
    path: rel,
    kind,
    verified: verify.status === 0,
    verifyError: verify.status === 0 ? undefined : (verify.stderr.trim().split('\n').pop() ?? 'unknown').replace(app, '<app>'),
    info: parseCodesignDetails(`${details.stderr}\n${details.stdout}`),
    entitlements: ent.status === 0 ? parseEntitlements(ent.stdout) : [],
  };
}

/** Whether `codesign --verify --deep --strict` accepts the app as a whole. */
export function deepVerify(app: string): { ok: boolean; error?: string } {
  const r = codesign(['--verify', '--deep', '--strict', app]);
  return r.status === 0 ? { ok: true } : { ok: false, error: r.stderr.trim().split('\n').pop()?.replace(app, '<app>') };
}

/** Closure input for the app: every native file's slices, with a predicate for what exists inside the app. */
export function closureInput(app: string, collected: Collected): { files: ClosureFile[]; exists: (rel: string) => boolean } {
  const root = fs.realpathSync(app);
  return {
    files: collected.machO.map((m) => ({ path: m.path, slices: m.slices })),
    exists: (rel) => {
      try {
        const real = fs.realpathSync(path.join(app, rel));
        return real.startsWith(`${root}${path.sep}`) && fs.statSync(real).isFile();
      } catch {
        return false;
      }
    },
  };
}
