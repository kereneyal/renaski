import { readdirSync } from 'node:fs';
import path from 'node:path';

/** Every database suite, recursively, in a stable order; never follow symlinks. */
export function discoverDatabaseSuites(root: string): string[] {
  const files: string[] = [];
  function visit(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith('.db.test.ts')) files.push(file);
    }
  }
  visit(root);
  return files.sort();
}

/** Run each suite through its own disposable run, serially. A failed suite never hides the others. */
export async function runDatabaseSuites(suites: readonly string[], run: (suite: string) => Promise<number>): Promise<number> {
  if (suites.length === 0) throw new Error('No database test suites found');
  let exitCode = 0;
  for (const suite of suites) {
    const result = await run(suite);
    if (result !== 0) exitCode = result;
  }
  return exitCode;
}
