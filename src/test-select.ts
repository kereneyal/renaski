import path from 'node:path';

/*
 * Which tests a change can affect. Pure. Fails safe: only a TypeScript file
 * under src/ or desktop/src/ that still exists can narrow the choice, through
 * the relative imports that reach it (and the tests that name it, for those
 * that read a source as text). Every other change runs the whole suite: a
 * lockfile, package.json, a script, an NSIS or CJS file, JSON (the catalogues
 * among it), a fixture, a workflow, a third-party record, a document, a
 * deleted file. A test reads such files by folder or by a path it builds, and
 * no import shows that, so no smaller set can be proven for them.
 */

const IMPORT = /(?:from\s+|import\s*\(\s*|require\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
/** The only changes the import graph can place. */
const MAPPED = /^(?:src|desktop\/src)\/.+\.tsx?$/;
/** Generated code is rebuilt from the schema; a change to it is a change to everything that uses the database. */
const NOT_MAPPED = /^src\/generated\//;

export interface Selection {
  tests: string[];
  /** True when the whole suite must run. */
  all: boolean;
  /** Why it must: the changed files no mapping covers. */
  unmapped: string[];
}

export const isTest = (file: string): boolean => /\.test\.tsx?$/.test(file);

export function affectedTests(sources: ReadonlyMap<string, string>, changed: readonly string[]): Selection {
  const tests = [...sources.keys()].filter(isTest).sort();
  // A file that is gone cannot be followed through its importers: everything runs.
  const unmapped = changed.filter((f) => !MAPPED.test(f) || NOT_MAPPED.test(f) || !sources.has(f));
  if (unmapped.length > 0) return { tests, all: true, unmapped };
  const importers = new Map<string, Set<string>>();
  for (const [file, text] of sources) {
    for (const m of text.matchAll(IMPORT)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]!));
      const target = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => sources.has(c));
      if (!target) continue;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target)!.add(file);
    }
  }
  const reached = new Set<string>();
  const visit = (file: string): void => {
    if (reached.has(file)) return;
    reached.add(file);
    for (const by of importers.get(file) ?? []) visit(by);
  };
  for (const f of changed) {
    visit(f);
    const name = path.posix.basename(f);
    for (const t of tests) if (sources.get(t)!.includes(name)) visit(t);
  }
  return { tests: tests.filter((t) => reached.has(t)), all: false, unmapped: [] };
}

export type ChangeRange = { ok: true; base: string; label: string } | { ok: false; reason: string };

/**
 * What the change is. `--base <ref>`: every commit since the merge base with it,
 * and what is not committed. Without it: what is not committed; when nothing
 * is, the last commit, so a run after `git commit` still checks the commit.
 */
export function changeRange(argv: readonly string[], facts: { uncommitted: boolean; headHasParent: boolean }): ChangeRange {
  const at = argv.indexOf('--base');
  if (at >= 0) {
    const ref = argv[at + 1];
    if (!ref || ref.startsWith('--')) return { ok: false, reason: '--base needs a commit or branch after it' };
    return { ok: true, base: ref, label: `changes since the merge base with ${ref}` };
  }
  if (facts.uncommitted) return { ok: true, base: 'HEAD', label: 'what is not committed' };
  if (!facts.headHasParent) return { ok: false, reason: 'nothing is uncommitted and HEAD has no parent: name the range with --base <ref>' };
  return { ok: true, base: 'HEAD~1', label: 'nothing is uncommitted, so the last commit (HEAD~1..HEAD)' };
}
