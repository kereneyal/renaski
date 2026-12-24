import { COMPANY_NOT_NAMED } from '../employer';
import { toPlainPunctuation } from './prompts';

/*
 * Whether a cover letter names the company it was written for (#614). A
 * letter that greets another company is refused, never stored.
 *
 * Pure. The letter has already been through toPlainPunctuation (F8.1), so the
 * name is compared through the same pass: an en dash in a company name reads
 * as the plain " - " the letter carries.
 */

/** Names a letter may not be checked against: the candidate gave none, or the page's own placeholder. */
const UNNAMED = new Set<string>([COMPANY_NOT_NAMED, 'Unknown company']);

/** The first non-empty line: the greeting the prompt asks for ("Hi {company} team,"). */
function greetingLine(letter: string): string {
  return letter.split('\n').find((line) => line.trim().length > 0) ?? '';
}

/**
 * True when the letter is fine on the company: it greets a named person (the
 * addressee is the candidate's own choice), or the company is unnamed, or the
 * greeting carries the company's exact name.
 */
export function letterNamesCompany(letter: string, companyName: string, addressee?: string): boolean {
  if (addressee?.trim()) return true;
  const name = companyName.trim();
  if (name.length === 0 || UNNAMED.has(name)) return true;
  const target = toPlainPunctuation(name);
  return toPlainPunctuation(greetingLine(letter)).includes(target);
}
