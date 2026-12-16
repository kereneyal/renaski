import fs from 'node:fs';
import path from 'node:path';
import { CliPruneError, EXPECTED_CLI_ONLY, planCliPrune, unexpectedCliPrune, type InstalledPackage } from './prisma-cli-prune';
import { cliOrEngine } from './rules';

/*
 * Applies prisma-cli-prune.ts to an install (ADR 1069): reads every installed
 * package's manifest, derives what only the Prisma CLI reaches, compares it with
 * the expected list, removes it, and then reads the whole install again: no path
 * the forbidden rules call the CLI, an engine (none ships since Prisma 7, ADR 1071) or another database's query compiler may be left.
 */

/** Every installed package folder under `<dir>/node_modules`, with its manifest's dependency fields. Links are not followed. */
export function readInstalledPackages(dir: string): InstalledPackage[] {
  const out: InstalledPackage[] = [];
  const visitModules = (rel: string): void => {
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (e.name.startsWith('@')) {
        for (const s of fs.readdirSync(path.join(abs, e.name), { withFileTypes: true })) if (s.isDirectory()) visitPackage(`${rel}/${e.name}/${s.name}`);
      } else visitPackage(`${rel}/${e.name}`);
    }
  };
  const visitPackage = (rel: string): void => {
    const manifest = path.join(dir, rel, 'package.json');
    if (!fs.existsSync(manifest)) return;
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Omit<InstalledPackage, 'path'>;
    out.push({ path: rel, dependencies: m.dependencies, optionalDependencies: m.optionalDependencies, peerDependencies: m.peerDependencies, peerDependenciesMeta: m.peerDependenciesMeta });
    visitModules(`${rel}/node_modules`);
  };
  visitModules('node_modules');
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Every path under `<dir>/node_modules` the forbidden rules call the Prisma CLI or an engine the app does not run. */
export function cliOrEngineLeft(dir: string): string[] {
  const left: string[] = [];
  const visit = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = `${rel}/${e.name}`;
      if (cliOrEngine(name)) left.push(name);
      else if (e.isDirectory() && !e.isSymbolicLink()) visit(name);
    }
  };
  if (fs.existsSync(path.join(dir, 'node_modules'))) visit('node_modules');
  return left.sort();
}

export interface CliPruneReport {
  removed: string[];
  bytes: number;
  kept: number;
  /** The query compilers for databases other than PostgreSQL taken out of @prisma/client's runtime (ADR 1071). */
  compilers: string[];
}

/**
 * @prisma/client 7 carries a WebAssembly query compiler for every database Prisma supports; the generated client
 * loads PostgreSQL's only. The others are removed, by the same rule the gate refuses them with (`rules.ts:cliOrEngine`).
 */
function pruneOtherQueryCompilers(dir: string): { files: string[]; bytes: number } {
  const runtime = path.join(dir, 'node_modules', '@prisma', 'client', 'runtime');
  if (!fs.existsSync(runtime)) return { files: [], bytes: 0 };
  const files: string[] = [];
  let bytes = 0;
  for (const e of fs.readdirSync(runtime, { withFileTypes: true })) {
    const rel = `node_modules/@prisma/client/runtime/${e.name}`;
    if (!e.isFile() || !cliOrEngine(rel)) continue;
    bytes += fs.statSync(path.join(runtime, e.name)).size;
    fs.rmSync(path.join(runtime, e.name));
    files.push(rel);
  }
  if (!fs.existsSync(path.join(runtime, 'query_compiler_fast_bg.postgresql.js'))) throw new CliPruneError("PostgreSQL's query compiler is missing from @prisma/client's runtime");
  return { files: files.sort(), bytes };
}

function sizeOf(p: string): number {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, e) => n + sizeOf(path.join(p, e)), 0);
}

/** Removes the Prisma CLI and what only it reaches from the install in `dir` (which holds package.json and node_modules). */
export function pruneCli(dir: string, expected: readonly string[] = EXPECTED_CLI_ONLY): CliPruneReport {
  const root = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
  const plan = planCliPrune(readInstalledPackages(dir), [...Object.keys(root.dependencies ?? {}), ...Object.keys(root.optionalDependencies ?? {})]);
  const diff = unexpectedCliPrune(plan, expected);
  if (diff.extra.length > 0 || diff.missing.length > 0) {
    throw new CliPruneError(`the packages only the Prisma CLI reaches are not the expected ones (extra: ${diff.extra.join(', ') || 'none'}; missing: ${diff.missing.join(', ') || 'none'}); a Prisma update needs a person to look at them`);
  }
  let bytes = 0;
  for (const f of plan.folders) {
    const abs = path.join(dir, f);
    bytes += sizeOf(abs);
    fs.rmSync(abs, { recursive: true });
  }
  const compilers = pruneOtherQueryCompilers(dir);
  bytes += compilers.bytes;
  const left = cliOrEngineLeft(dir);
  if (left.length > 0) throw new CliPruneError(`after the Prisma CLI was removed the install still holds ${left[0]}${left.length > 1 ? ` and ${left.length - 1} more` : ''}`);
  return { removed: plan.folders, bytes, kept: plan.kept, compilers: compilers.files };
}
