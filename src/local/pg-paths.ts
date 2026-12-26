/*
 * The paths the built-in Postgres is given on Windows (pure).
 *
 * EDB's Windows Postgres reads its command line in the system's legacy code
 * page: a character that page lacks arrives as "?", and initdb, which checks
 * paths against the UTF-8 it is told to use, refuses even the ones it has
 * (PostgreSQL bugs #16926 and #19052; no upstream fix). A folder named in
 * Hebrew, Chinese or with an accent therefore cannot be handed to it as it
 * stands. Windows' short (8.3) name of the same folder is plain ASCII when the
 * disk keeps one, and Postgres is given that. The disk may keep none: then
 * there is nothing safe to give, and the start stops before anything is made.
 * Only the arguments change: Node itself reads and writes the long paths.
 */

/** Printable ASCII and nothing a Windows path may not hold: such a path reaches Postgres unchanged. */
export function plainPath(p: string): boolean {
  return /^[\x20-\x7e]*$/.test(p) && !/[?*"<>|]/.test(p);
}

export type PgPathVerdict =
  | { ok: true; path: string; via: 'as-is' | 'short' }
  | { ok: false; reason: 'no-short-name' | 'other-folder' };

/**
 * `short`: what Windows answered as the folder's short path, null when it
 * answered nothing; `sameFolder`: whether that answer opens the very folder
 * `long` names (its final path and its file id), checked by the caller.
 */
export function pgPathVerdict(long: string, short: string | null, sameFolder: boolean): PgPathVerdict {
  if (plainPath(long)) return { ok: true, path: long, via: 'as-is' };
  if (short === null || !plainPath(short)) return { ok: false, reason: 'no-short-name' };
  if (!sameFolder) return { ok: false, reason: 'other-folder' };
  return { ok: true, path: short, via: 'short' };
}

/** What the person reads when the folder cannot be given to Postgres. Nothing has been made at that point. */
export function unicodePathMessage(folder: string, reason: 'no-short-name' | 'other-folder', detail?: string): string {
  const why =
    reason === 'no-short-name'
      ? 'its name has characters the database cannot read on Windows, and this disk keeps no short (8.3) name for it'
      : 'Windows answered a short name for it that does not lead back to the same folder';
  return (
    `Renaski cannot set up its database in ${folder}: ${why}. Nothing was created or changed. ` +
    'This happens when the Windows account name uses letters outside English (for example Hebrew). ' +
    'This build cannot run there yet. Please report it; a Windows account whose folder name uses English letters works.' +
    (detail ? ` (Windows said: ${detail.replace(/\s+/g, ' ').slice(0, 300)})` : '')
  );
}
