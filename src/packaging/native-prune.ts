/*
 * Which files of the Postgres bundle can never run, and so go (ADR 1064, P3-M1b,
 * finding F11). Pure. An extension module (a `.dylib` in lib/postgresql) that asks
 * for a library the bundle does not hold, or for one at an absolute path outside
 * it and outside the system folders, cannot be loaded on any user's machine: the
 * server would fail `CREATE EXTENSION` with a dynamic-loader error. Such a module
 * is not a smaller feature, it is a file that cannot work, and a signed, notarized
 * package should not carry a library that points at /Library/edb. The decision is
 * derived from the files' own load commands, never from a list of names; the build
 * then compares what was derived with `EXPECTED_PRUNED_LIBS` and stops if they
 * differ, so a newer vendor drop that adds such a file needs a person to look at it.
 *
 * With a module goes the extension that names it (`module_pathname` in its
 * `.control` file) and that extension's script files, so no half of an extension
 * is left to be created and fail.
 */

/** The system folders macOS owns. */
const SYSTEM = ['/usr/lib/', '/System/Library/'];

export interface ExtensionLib {
  /** File name in lib/postgresql. */
  name: string;
  /** Every dependency name of every slice, as written in the load commands. */
  dependencies: readonly string[];
}

export interface ControlFile {
  /** File name in share/postgresql/extension, ending in `.control`. */
  name: string;
  text: string;
}

/** The reasons an extension module cannot load: one per dependency that is neither in the bundle nor in a system folder. Empty = it can. */
export function whyUnloadable(lib: ExtensionLib, inBundle: (rpathName: string) => boolean): string[] {
  const why: string[] = [];
  for (const dep of lib.dependencies) {
    if (SYSTEM.some((p) => dep.startsWith(p))) continue;
    if (dep.startsWith('@rpath/') || dep.startsWith('@loader_path/') || dep.startsWith('@executable_path/')) {
      const base = dep.slice(dep.lastIndexOf('/') + 1);
      if (!inBundle(base)) why.push(`${dep} is not in the bundle`);
    } else why.push(`${dep} is outside the bundle and the system folders`);
  }
  return why;
}

/** The module an extension loads: the last part of `module_pathname = '$libdir/<name>'`, or null when it names none. */
export function controlModule(text: string): string | null {
  const m = /^\s*module_pathname\s*=\s*'([^']*)'/m.exec(text);
  if (!m) return null;
  const last = m[1]!.slice(m[1]!.lastIndexOf('/') + 1);
  return last.length > 0 ? last : null;
}

export interface PrunePlan {
  /** Module file names (lib/postgresql) to remove, with why. */
  libs: { name: string; why: string[] }[];
  /** File names in share/postgresql/extension to remove: the controls and the scripts of the extensions that load a removed module. */
  extensionFiles: string[];
}

export interface PruneInput {
  libs: readonly ExtensionLib[];
  /** Whether an `@rpath` name resolves to a file in the bundle's lib folder. */
  inBundle: (name: string) => boolean;
  controls: readonly ControlFile[];
  /** Every file name in share/postgresql/extension. */
  extensionFiles: readonly string[];
  /** Dependency base names (and module names) that a file that stays asks for. */
  keptNeeds: ReadonlySet<string>;
}

export class PruneError extends Error {}

export function planPrune(input: PruneInput): PrunePlan {
  const libs = input.libs.map((l) => ({ name: l.name, why: whyUnloadable(l, input.inBundle) })).filter((l) => l.why.length > 0);
  const removed = new Set(libs.map((l) => l.name.replace(/\.dylib$/, '')));
  for (const l of libs) if (input.keptNeeds.has(l.name)) throw new PruneError(`${l.name} cannot load but a file that stays asks for it`);
  const extensions = input.controls.filter((c) => {
    const module = controlModule(c.text);
    return module !== null && removed.has(module.replace(/\.dylib$/, ''));
  }).map((c) => c.name.replace(/\.control$/, ''));
  const files = input.extensionFiles.filter((f) => extensions.some((e) => f === `${e}.control` || f.startsWith(`${e}--`)));
  return { libs: libs.sort((a, b) => (a.name < b.name ? -1 : 1)), extensionFiles: [...new Set(files)].sort() };
}

/**
 * What the 16.16 bundle is expected to lose, checked against the derived plan on every build:
 * the Perl, Python and Tcl language modules and their transforms (they load an interpreter from EDB's installer
 * folder, `/Library/edb/languagepack`), and `pgxml` (the xml2 extension, which needs a libxslt the package lacks).
 */
export const EXPECTED_PRUNED_LIBS: readonly string[] = [
  'bool_plperl.dylib',
  'hstore_plperl.dylib',
  'hstore_plpython3.dylib',
  'jsonb_plperl.dylib',
  'jsonb_plpython3.dylib',
  'ltree_plpython3.dylib',
  'pgxml.dylib',
  'plperl.dylib',
  'plpython3.dylib',
  'pltcl.dylib',
];

export function unexpectedPrune(plan: PrunePlan): { extra: string[]; missing: string[] } {
  const got = new Set(plan.libs.map((l) => l.name));
  return { extra: [...got].filter((n) => !EXPECTED_PRUNED_LIBS.includes(n)).sort(), missing: EXPECTED_PRUNED_LIBS.filter((n) => !got.has(n)) };
}
