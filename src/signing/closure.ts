import path from 'node:path';
import type { MachOSlice } from '../packaging/macho-deps';

/*
 * Whether every library a native file asks for is found where the loader will
 * look (ADR 1064, P3-M1a). Pure: the files that exist arrive as a predicate, so
 * the check runs on a fixture as well as on an app. A library is accepted from
 * the bundle itself or from the system folders macOS owns; nothing else (no
 * /usr/local, no /opt, no Homebrew, no home folder, no /Library).
 */

const SYSTEM_PREFIXES: readonly string[] = ['/usr/lib/', '/System/Library/'];

export interface ClosureFile {
  /** Path relative to the .app. */
  path: string;
  slices: readonly MachOSlice[];
}

export interface ClosureOptions {
  /** Whether a path relative to the .app is a file (links followed) that lies inside the .app. */
  exists: (relativePath: string) => boolean;
  /** Names the bundle is known not to contain and that nothing needs (for example an extension that cannot be created). */
  tolerated?: ReadonlySet<string>;
}

/** The folder `@executable_path` means for a file: the MacOS folder of the nearest enclosing app, else the main app's. */
function executableDir(file: string): string {
  const nested = /^((?:.*\/)?[^/]+\.app)\/Contents\//.exec(file);
  return nested?.[1] !== undefined ? `${nested[1]}/Contents/MacOS` : 'Contents/MacOS';
}

function expand(rpath: string, file: string): string {
  const base = rpath.startsWith('@executable_path') ? executableDir(file) : path.posix.dirname(file);
  const rest = rpath.replace(/^@(?:loader|executable)_path\/?/, '');
  return path.posix.normalize(path.posix.join(base, rest));
}

const MAIN_PROGRAM = 'Contents/MacOS/Renaski';
/** A framework of the app is loaded by the app's own process, so the loader also tries the run paths of the main program (dyld follows the chain of loaders back to it). */
const INHERITS_MAIN = /^Contents\/Frameworks\/[^/]+\.framework\//;

export function closureProblems(files: readonly ClosureFile[], options: ClosureOptions): string[] {
  const problems: string[] = [];
  const main = files.find((f) => f.path === MAIN_PROGRAM);
  for (const file of files) {
    for (const slice of file.slices) {
      for (const dep of slice.dependencies) {
        const name = dep.name;
        if (name === slice.installName) continue;
        if (SYSTEM_PREFIXES.some((p) => name.startsWith(p))) continue;
        if (name.startsWith('@rpath/')) {
          const rest = name.slice(7);
          const own = slice.rpaths.some((r) => options.exists(path.posix.normalize(path.posix.join(expand(r, file.path), rest))));
          const inherited = !own && main !== undefined && INHERITS_MAIN.test(file.path) && main.slices.some((m) => m.rpaths.some((r) => options.exists(path.posix.normalize(path.posix.join(expand(r, main.path), rest)))));
          const found = own || inherited;
          if (!found && !options.tolerated?.has(path.posix.basename(rest))) problems.push(`${file.path} (${slice.arch}): ${name} is not found in the bundle through the run paths the file carries`);
        } else if (name.startsWith('@loader_path/') || name.startsWith('@executable_path/')) {
          const found = options.exists(expand(name, file.path));
          if (!found) problems.push(`${file.path} (${slice.arch}): ${name} does not exist`);
        } else {
          problems.push(`${file.path} (${slice.arch}): loads ${name}, which is outside the bundle and the system folders`);
        }
      }
    }
  }
  return problems;
}
