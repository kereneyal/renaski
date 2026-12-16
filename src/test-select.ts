import path from 'node:path';

/*
 * Which tests a change can affect: every test file that is changed, or that
 * reaches a changed file through relative imports. Pure. Files that tests read
 * without importing (a catalogue, a config, a script) are matched by their name
 * in the test's text. Over-selecting is fine; a change nothing can place asks for everything.
 */

const IMPORT = /(?:from\s+|import\s*\(\s*|require\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
/** What every test depends on. */
const GLOBAL = /^(?:package(?:-lock)?\.json|tsconfig\.json|prisma\/schema\.prisma)$/;

export interface Selection {
  tests: string[];
  /** Set when the change touches what every test depends on. */
  all: boolean;
}

export function affectedTests(sources: ReadonlyMap<string, string>, changed: readonly string[]): Selection {
  const tests = [...sources.keys()].filter((f) => f.endsWith('.test.ts') || f.endsWith('.test.tsx')).sort();
  if (changed.some((f) => GLOBAL.test(f) && f !== 'package.json')) return { tests, all: true };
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
  return { tests: tests.filter((t) => reached.has(t)), all: false };
}
