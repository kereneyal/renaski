import { existsSync, readFileSync } from 'node:fs';
import { parseTerms } from './guard';

/**
 * Where the person's private terms come from, in order: the PRIVACY_GUARD_TERMS variable (terms separated by commas or
 * line breaks), the file PRIVACY_GUARD_TERMS_FILE names, or `.privacy-terms` in the working folder (gitignored).
 * Nothing here logs, prints or returns the terms' origin beyond which kind of source answered.
 */
export function loadPrivateTerms(env?: Partial<Record<'PRIVACY_GUARD_TERMS' | 'PRIVACY_GUARD_TERMS_FILE', string>>, cwd = process.cwd()): { terms: string[]; source: 'variable' | 'file' | 'none' } {
  const inline = env ? env.PRIVACY_GUARD_TERMS : process.env.PRIVACY_GUARD_TERMS;
  if (inline && parseTerms(inline).length > 0) return { terms: parseTerms(inline), source: 'variable' };
  const path = (env ? env.PRIVACY_GUARD_TERMS_FILE : process.env.PRIVACY_GUARD_TERMS_FILE) || `${cwd}/.privacy-terms`;
  if (existsSync(path)) {
    const terms = parseTerms(readFileSync(path, 'utf8'));
    if (terms.length > 0) return { terms, source: 'file' };
  }
  return { terms: [], source: 'none' };
}
