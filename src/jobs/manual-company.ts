import { createHash } from 'node:crypto';

/*
 * Identity of a pasted posting's company (MANUAL rows). The name the person
 * typed is stored as typed; only the KEY that finds the row is derived from it.
 * The old key was an ASCII slug, which erased every non-Latin letter, so
 * "בנק הפועלים" and "מערך הדיגיטל הלאומי" both became "company" (#614).
 *
 * Pure: no database. manual-job.ts reads and writes the row.
 */

export const MANUAL_TOKEN_PREFIX = 'manual-';
/** 128 bits of the digest: far beyond any collision a person could make by typing. */
const TOKEN_DIGEST_HEX = 32;

/**
 * The company's name as it is stored and shown, and the identity its key is
 * made of: Unicode NFC, every run of Unicode whitespace inside it one ASCII
 * space, the ends trimmed. Nothing else changes: no translation, transliteration,
 * case, punctuation or letter is touched.
 */
export function canonicalCompanyName(name: string): string {
  return name.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** The atsToken of a new MANUAL company: a digest of the canonical name, never the name itself. */
export function manualCompanyToken(name: string): string {
  const digest = createHash('sha256').update(canonicalCompanyName(name), 'utf8').digest('hex');
  return `${MANUAL_TOKEN_PREFIX}${digest.slice(0, TOKEN_DIGEST_HEX)}`;
}

/** Whether a stored company name is the name that was asked for, by identity (never by a legacy token). */
export function companyNameMatches(stored: string, requested: string): boolean {
  return canonicalCompanyName(stored) === canonicalCompanyName(requested);
}
