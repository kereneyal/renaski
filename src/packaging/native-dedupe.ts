/*
 * Redundant copies of the Postgres libraries (ADR 1064, P3-M1a). Pure.
 *
 * The 16.16 bundle ships `libX.dylib`, `libX.N.dylib` and `libX.N.M.dylib` as
 * three real files with the same bytes, where 16.14 shipped links. Nothing but
 * the names a program or a library actually asks for (`@rpath/<name>` in its
 * load commands) is ever loaded by name; the others exist for the linker, at
 * build time. For each group of files with identical bytes and mode:
 *
 *   - one name stays a real file: the most specific name that is asked for
 *     (or, if none is, the most specific name);
 *   - every other name that is asked for becomes a relative link to it;
 *   - a name nobody asks for is removed.
 *
 * Files whose bytes or mode differ are never grouped, so nothing that is not
 * proven identical is touched.
 */

export interface LibraryFile {
  name: string;
  sha256: string;
  size: number;
  /** Permission bits, e.g. 0o644. */
  mode: number;
}

export interface DedupePlan {
  /** Names that stay real files, one per group, with the names that follow them. */
  groups: { keep: string; links: string[]; removed: string[]; bytes: number }[];
  /** Bytes the removal and the links free: the size of every file that is no longer a real file. */
  savedBytes: number;
}

const specific = (a: string, b: string): number => b.length - a.length || (a < b ? -1 : 1);

export function planDedupe(files: readonly LibraryFile[], asked: ReadonlySet<string>): DedupePlan {
  const byContent = new Map<string, LibraryFile[]>();
  for (const f of files) {
    const key = `${f.sha256}:${f.size}:${f.mode}`;
    byContent.set(key, [...(byContent.get(key) ?? []), f]);
  }
  const groups: DedupePlan['groups'] = [];
  let savedBytes = 0;
  for (const members of [...byContent.values()].sort((x, y) => (x[0]!.name < y[0]!.name ? -1 : 1))) {
    if (members.length < 2) continue;
    const names = members.map((m) => m.name).sort(specific);
    const wanted = names.filter((n) => asked.has(n));
    const keep = (wanted.length > 0 ? wanted : names)[0]!;
    const links = wanted.filter((n) => n !== keep).sort();
    const removed = names.filter((n) => n !== keep && !asked.has(n)).sort();
    groups.push({ keep, links, removed, bytes: members[0]!.size });
    savedBytes += members[0]!.size * (names.length - 1);
  }
  return { groups, savedBytes };
}
