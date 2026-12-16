import { randomUUID } from 'node:crypto';
import type { MailCandidate } from '../mail/extract';

/*
 * What the saved mails of one upload offered, between the review and the
 * import (ADR 1027). In memory only, as the import's rows are
 * (import-stash.ts): the mails themselves are never stored, and half an hour
 * or a restart forgets the candidates.
 */

/** Why a file offered nothing, said on the review page. */
export type MailFileNote = 'empty' | 'too-large' | 'no-links' | null;

export interface MailFile {
  name: string;
  subject: string;
  /** The sender's domain: who sent it, without the address. */
  sender: string | null;
  date: Date | null;
  candidates: MailCandidate[];
  ignored: number;
  over: number;
  note: MailFileNote;
}

export interface MailStash {
  id: string;
  files: MailFile[];
  createdAt: number;
}

const STASH_TTL_MS = 30 * 60_000;
const MAX_STASHES = 4;
const stashes = new Map<string, MailStash>();

export function stashMails(files: MailFile[]): MailStash {
  prune();
  while (stashes.size >= MAX_STASHES) stashes.delete(stashes.keys().next().value!);
  const stash: MailStash = { id: randomUUID(), files, createdAt: Date.now() };
  stashes.set(stash.id, stash);
  return stash;
}

export function getMails(id: string): MailStash | null {
  prune();
  return stashes.get(id) ?? null;
}

export function dropMails(id: string): void {
  stashes.delete(id);
}

function prune(): void {
  const cutoff = Date.now() - STASH_TTL_MS;
  for (const [id, stash] of stashes) {
    if (stash.createdAt < cutoff) stashes.delete(id);
  }
}

/** A candidate's field names on the review form: `f` the file, `c` the candidate. */
export const pickId = (f: number, c: number): string => `${f}-${c}`;
