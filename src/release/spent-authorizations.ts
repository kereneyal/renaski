import { createHash } from 'node:crypto';

/*
 * The record of notarization authorizations already spent (ADR 1064, P3-M1b2a).
 * Pure. "Good for one submission" has to hold across processes and days, so the
 * set of spent nonces lives in a file, one JSON line per spending, each line
 * hash-chained to the one before and to a header that says what the file is.
 * Single use fails closed: a missing record, a damaged line, a broken chain or a
 * nonce spent twice means single use cannot be proved, and the store refuses to
 * say what was spent, so the pipeline refuses to submit. The chain is
 * tamper-evident, not tamper-proof: deleting the whole file and starting a new
 * one is not detectable from the file alone, which is why an authorization also
 * expires (7 days at most) and names one exact image.
 */

const SPENT_FORMAT = 'renaski-spent-authorizations/1';

interface SpentLine {
  nonce: string;
  dmgSha256: string;
  at: string;
  prev: string;
  hash: string;
}

const GENESIS = createHash('sha256').update(SPENT_FORMAT).digest('hex');
const hashOf = (l: Omit<SpentLine, 'hash'>): string => createHash('sha256').update(JSON.stringify([l.nonce, l.dmgSha256, l.at, l.prev])).digest('hex');

/** A new, empty record: what is written once, before the first release. */
export const newSpentRecord = (): string => `${JSON.stringify({ format: SPENT_FORMAT })}\n`;

/** The nonces a record says were spent, or why it cannot be trusted to say. `undefined` text is a record that does not exist. */
export function readSpent(text: string | undefined): { used: Set<string>; problems: string[] } {
  const used = new Set<string>();
  if (text === undefined) return { used, problems: ['the record of spent authorizations does not exist: single use cannot be proved'] };
  const lines = text.split('\n').filter((l) => l.length > 0);
  const problems: string[] = [];
  try {
    if (JSON.parse(lines[0] ?? 'null')?.format !== SPENT_FORMAT) problems.push('the record of spent authorizations has no valid header');
  } catch {
    problems.push('the record of spent authorizations has no valid header');
  }
  let prev = GENESIS;
  lines.slice(1).forEach((raw, i) => {
    let l: SpentLine;
    try {
      l = JSON.parse(raw) as SpentLine;
    } catch {
      problems.push(`line ${i + 2} of the record is damaged`);
      return;
    }
    if (typeof l.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(l.nonce) || typeof l.dmgSha256 !== 'string') problems.push(`line ${i + 2} of the record is not a spending`);
    else if (l.prev !== prev || hashOf(l) !== l.hash) problems.push(`line ${i + 2} of the record does not follow the one before it: the record was edited`);
    else if (used.has(l.nonce)) problems.push(`line ${i + 2} spends an authorization a second time`);
    else used.add(l.nonce);
    prev = typeof l.hash === 'string' ? l.hash : prev;
  });
  return problems.length > 0 ? { used: new Set(), problems } : { used, problems };
}

/** The record with one more spending at its end. Refuses a record it cannot trust, and a nonce it already holds. */
export function spend(text: string | undefined, entry: { nonce: string; dmgSha256: string; at: string }): string {
  const { used, problems } = readSpent(text);
  if (problems.length > 0) throw new Error(problems[0]);
  if (used.has(entry.nonce)) throw new Error('this authorization was already spent');
  const lines = text!.split('\n').filter((l) => l.length > 0);
  const last = lines.length > 1 ? (JSON.parse(lines.at(-1)!) as SpentLine).hash : GENESIS;
  const base = { nonce: entry.nonce, dmgSha256: entry.dmgSha256, at: entry.at, prev: last };
  return `${text}${JSON.stringify({ ...base, hash: hashOf(base) })}\n`;
}

/** The pipeline's view of the record, over a read and a write of the file. Every question about a record that cannot be trusted throws, so the step that asked fails. */
export function spentStore(io: { read(): string | undefined; write(text: string): void; now(): string }): { used(): ReadonlySet<string>; consume(nonce: string, dmgSha256?: string): void } {
  return {
    used() {
      const { used, problems } = readSpent(io.read());
      if (problems.length > 0) throw new Error(problems[0]);
      return used;
    },
    consume(nonce, dmgSha256 = '') {
      io.write(spend(io.read(), { nonce, dmgSha256, at: io.now() }));
    },
  };
}
