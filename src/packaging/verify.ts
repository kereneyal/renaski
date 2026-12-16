import type { ManifestEntry } from './scan';

/*
 * Whether what is on a disk is what the build said it made (ADR 1064, P1-5).
 * Pure: `package:verify` reads the folders and the files; this compares. A
 * checksum line is `<sha256>  <name>`; a manifest is the gate's own listing.
 */

export interface ManifestDifference {
  missing: string[];
  extra: string[];
  changed: string[];
}

const key = (e: ManifestEntry): string => `${e.kind}:${e.sha256}:${e.size}`;

/** Entries under `prefix` in `expected` against the same in `actual`, by path, kind, hash and size. */
export function compareManifests(expected: readonly ManifestEntry[], actual: readonly ManifestEntry[], prefix = ''): ManifestDifference {
  const pick = (list: readonly ManifestEntry[]): Map<string, string> => new Map(list.filter((e) => e.path.startsWith(prefix)).map((e) => [e.path.slice(prefix.length), key(e)]));
  const want = pick(expected);
  const have = pick(actual);
  return {
    missing: [...want.keys()].filter((p) => !have.has(p)).sort(),
    extra: [...have.keys()].filter((p) => !want.has(p)).sort(),
    changed: [...want.keys()].filter((p) => have.has(p) && have.get(p) !== want.get(p)).sort(),
  };
}

export const identical = (d: ManifestDifference): boolean => d.missing.length + d.extra.length + d.changed.length === 0;

/** The hash a checksums file lists for `name`, or null when it lists none or the line is not a SHA-256. */
export function checksumFor(text: string, name: string): string | null {
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1]!;
  }
  return null;
}
