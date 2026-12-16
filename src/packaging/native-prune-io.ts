import fs from 'node:fs';
import path from 'node:path';
import { readMachO } from './macho-deps';
import { askedNames, closureProblems } from './native-dedupe-io';
import { EXPECTED_PRUNED_LIBS, PruneError, planPrune, unexpectedPrune } from './native-prune';

/*
 * Applies native-prune.ts to a package's `native/` folder and to the Prisma
 * engines (ADR 1064, P3-M1b). Everything is derived from the files' load
 * commands; what was derived is compared with the expected list; afterwards the
 * whole bundle must have no unresolved dependency at all (nothing is tolerated).
 */

export interface PruneReport {
  libs: string[];
  extensionFiles: string[];
  bytes: number;
}

export function pruneNativeBundle(native: string): PruneReport {
  const lib = path.join(native, 'lib');
  const modules = path.join(lib, 'postgresql');
  const extDir = path.join(native, 'share', 'postgresql', 'extension');
  const libs = fs
    .readdirSync(modules, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.dylib'))
    .map((e) => {
      const slices = readMachO(fs.readFileSync(path.join(modules, e.name)));
      if (!slices) throw new PruneError(`lib/postgresql/${e.name} is not a Mach-O file`);
      return { name: e.name, dependencies: slices.flatMap((s) => s.dependencies.map((d) => d.name).filter((n) => n !== s.installName)) };
    });
  const extensionFiles = fs.readdirSync(extDir);
  const plan = planPrune({
    libs,
    inBundle: (name) => fs.existsSync(path.join(lib, name)),
    controls: extensionFiles.filter((f) => f.endsWith('.control')).map((f) => ({ name: f, text: fs.readFileSync(path.join(extDir, f), 'utf8') })),
    extensionFiles,
    keptNeeds: askedNames(native),
  });
  const diff = unexpectedPrune(plan);
  if (diff.extra.length > 0 || diff.missing.length > 0) {
    throw new PruneError(`the files that cannot load are not the expected ones (extra: ${diff.extra.join(', ') || 'none'}; missing: ${diff.missing.join(', ') || 'none'}); a new vendor drop needs a person to look at them`);
  }
  let bytes = 0;
  for (const l of plan.libs) {
    const f = path.join(modules, l.name);
    bytes += fs.statSync(f).size;
    fs.rmSync(f);
  }
  for (const name of plan.extensionFiles) {
    const f = path.join(extDir, name);
    bytes += fs.statSync(f).size;
    fs.rmSync(f);
  }
  // Nothing is tolerated any more: every library any file asks for is in the bundle.
  const problems = closureProblems(native, new Set());
  if (problems.length > 0) throw new PruneError(`after the unloadable files were removed the bundle still has an unresolved dependency: ${problems[0]}`);
  // And no module is left that loads something outside the bundle.
  for (const e of fs.readdirSync(modules, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith('.dylib')) continue;
    for (const s of readMachO(fs.readFileSync(path.join(modules, e.name))) ?? []) {
      for (const d of s.dependencies) {
        if (d.name !== s.installName && !d.name.startsWith('@') && !d.name.startsWith('/usr/lib/') && !d.name.startsWith('/System/Library/')) throw new PruneError(`lib/postgresql/${e.name} still loads ${d.name}`);
      }
    }
  }
  return { libs: plan.libs.map((l) => l.name), extensionFiles: plan.extensionFiles, bytes };
}

export { EXPECTED_PRUNED_LIBS };
