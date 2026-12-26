import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { dataDirFor } from '../local/data-dir';
import { testIsolationActive } from '../test-isolation';

/** Canonical employer key → alternative spellings. The values are local user data. */
export type EmployerAliases = Readonly<Record<string, readonly string[]>>;
export type EmployerAliasResult = { status: 'loaded' | 'missing' | 'invalid'; aliases: EmployerAliases };
const MAX_BYTES = 64 * 1024;
const Alias = z.string().trim().min(3).max(200);
const AliasFile = z.record(Alias, z.array(Alias).min(1).max(50));

/** Read only the explicitly provided file, never log a value or a path. */
export function readEmployerAliases(file: string): EmployerAliasResult {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return { status: 'invalid', aliases: {} };
    const parsed = AliasFile.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success || Object.keys(parsed.data).length > 200) return { status: 'invalid', aliases: {} };
    return { status: 'loaded', aliases: Object.fromEntries(Object.entries(parsed.data).map(([key, values]) => [key.toLowerCase(), [...new Set(values.map((v) => v.toLowerCase()))]])) };
  } catch (err) {
    return { status: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid', aliases: {} };
  }
}

/** Test processes cannot read the installed user's file. New installations start empty. */
export function localEmployerAliases(): EmployerAliasResult {
  if (testIsolationActive() || process.env.NODE_ENV === 'test') return { status: 'missing', aliases: {} };
  return readEmployerAliases(join(dataDirFor(process.platform, process.env, homedir()), 'employer-aliases.json'));
}
