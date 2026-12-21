import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readPe } from './pe';
import { EXPECTED_WIN_REMOVED, planWinPrune, unresolvedImports, type MissingImport, type WinBinary } from './win-postgres';
import type { WindowsRecord } from './win-record';

/* The Windows Postgres bundle on disk: pruned against what a person has looked at, given the Microsoft runtime when that is allowed, and read again. */

export class WinPayloadError extends Error {}

/** Every PE file under `dir`, named relative to `root`; a file of a program's or library's name that is not one is an error. */
function peFiles(root: string, dir = root): (WinBinary & { machine: string })[] {
  const out: (WinBinary & { machine: string })[] = [];
  const visit = (abs: string): void => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const file = path.join(abs, e.name);
      if (e.isDirectory()) visit(file);
      else if (e.isFile()) {
        const named = /\.(?:exe|dll|node|sys|ocx|cpl)$/i.test(e.name);
        const rel = path.relative(root, file).split(path.sep).join('/');
        const fd = fs.openSync(file, 'r');
        const head = Buffer.alloc(2);
        fs.readSync(fd, head, 0, 2, 0);
        fs.closeSync(fd);
        const pe = head.toString('latin1') === 'MZ' ? readPe(fs.readFileSync(file)) : null;
        if (pe) out.push({ path: rel, imports: pe.imports, machine: pe.machine });
        else if (named) throw new WinPayloadError(`${rel} is named as a Windows program or library and is not one`);
      }
    }
  };
  visit(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export interface WinPruneReport {
  removed: string[];
  unloadable: MissingImport[];
  bytes: number;
}

const digestOf = (names: readonly string[]): string => createHash('sha256').update(names.join('\n')).digest('hex');

export function pruneWindowsPostgres(native: string, record: WindowsRecord, expected: { count: number; sha256: string } = EXPECTED_WIN_REMOVED): WinPruneReport {
  const ext = path.join(native, 'share', 'extension');
  const extensionFiles = fs.readdirSync(ext);
  const libFiles = fs.readdirSync(path.join(native, 'lib'));
  const lib = peFiles(native, path.join(native, 'lib'));
  const locale = path.join(native, 'share', 'locale');
  const plan = planWinPrune({
    bin: peFiles(native, path.join(native, 'bin')),
    lib,
    libOther: libFiles.filter((n) => !lib.some((l) => l.path === `lib/${n}`)),
    controls: extensionFiles.filter((n) => n.endsWith('.control')).map((name) => ({ name, text: fs.readFileSync(path.join(ext, name), 'utf8') })),
    extensionFiles,
    catalogs: fs.readdirSync(locale, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.relative(locale, path.join(e.parentPath, e.name)).split(path.sep).join('/')),
    supplied: new Set(record.msvcRuntime.files.map((f) => f.name)),
  });
  const have = { count: plan.remove.length, sha256: digestOf(plan.remove) };
  if (have.count !== expected.count || have.sha256 !== expected.sha256) {
    throw new WinPayloadError(`what cannot run in the Postgres bundle is not what was reviewed (${have.count} files, list ${have.sha256}); a new bundle needs a person to look at it`);
  }
  let bytes = 0;
  for (const rel of plan.remove) {
    const file = path.join(native, rel);
    bytes += fs.statSync(file).size;
    fs.rmSync(file);
  }
  fs.rmSync(locale, { recursive: true });
  return { removed: plan.remove, unloadable: plan.unloadable, bytes };
}

/** The local DLL route is closed: the installer runs Microsoft's own installer as a prerequisite; no runtime DLL is copied. */
export function addMsvcRuntime(_native: string, _record: WindowsRecord, _from: string): never {
  throw new WinPayloadError("the DLL route is closed: Renaski runs Microsoft's installer as a prerequisite; no runtime DLL is copied");
}

/**
 * Every import of every program and library of an unpacked app, resolved the
 * way Windows will: Electron's against the app's own folder, Postgres's against
 * native/bin. Empty means a clean Windows 11 x64 can load all of it.
 */
export function appImportProblems(app: string, nativeInApp: string, provided: ReadonlySet<string> = new Set()): string[] {
  const problems: string[] = [];
  const all = peFiles(app);
  for (const b of all) if (b.machine !== 'x64') problems.push(`${b.path} is ${b.machine}, not x64`);
  const inPg = (p: string): boolean => p.startsWith(`${nativeInApp}/`);
  const groups = [
    { files: all.filter((b) => inPg(b.path)), beside: fs.readdirSync(path.join(app, nativeInApp, 'bin')) },
    { files: all.filter((b) => !inPg(b.path)), beside: fs.readdirSync(app) },
  ];
  for (const g of groups) {
    const askers = new Map<string, string[]>();
    for (const m of unresolvedImports(g.files, g.beside)) {
      // A Microsoft runtime DLL is missing from the app on purpose: the verified prerequisite installs it beside Renaski.
      if (provided.has(m.missing.toLowerCase())) continue;
      askers.set(m.missing, [...(askers.get(m.missing) ?? []), m.path]);
    }
    for (const [missing, by] of askers) problems.push(`${by[0]}${by.length > 1 ? ` and ${by.length - 1} more` : ''} needs ${missing}, which is neither in the package nor part of Windows`);
  }
  return problems;
}
