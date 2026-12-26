/*
 * The third way a Unicode folder reaches the built-in Postgres on Windows (ADR 1076), pure.
 *
 * Order (postgres.ts): the path as it stands when it is plain ASCII, else its
 * short (8.3) path (pg-paths.ts), else a directory junction with a plain name.
 * The junctions live in %ProgramData%\Renaski-<the account's SID>\, one folder
 * per Windows account, holding nothing but `pkg` (Postgres's own folder) and
 * `data` (the data folder). No data is ever written there: the cluster stays in
 * the account's own data folder, and a junction grants nothing its target's
 * permissions do not.
 *
 * Postgres's programs are RUN through `pkg`, so a folder another account could
 * have made or can change would be code running as this one. The folder is
 * therefore used only when its owner is this account, its permissions are not
 * inherited, and they allow nobody but this account and SYSTEM; anything else
 * is refused and left untouched. No Administrator right is asked for and no
 * Windows setting is changed: a standard account may make a folder in
 * ProgramData and a junction (shown as such an account, ADR 1076).
 */
import path from 'node:path';
import { z } from 'zod';
import { plainPath } from './pg-paths';

const LINK_NAMES = ['pkg', 'data'] as const;
export type LinkName = (typeof LINK_NAMES)[number];

export const SYSTEM_SID = 'S-1-5-18';
const LINK_FOLDER_PREFIX = 'Renaski-';
const MAX_SID_LENGTH = 184;

/** A security identifier as Windows writes it: plain ASCII, so the folder name is too. */
export function validSid(sid: string): boolean {
  return sid.length <= MAX_SID_LENGTH && /^S-1-\d{1,13}(-\d{1,10}){1,15}$/.test(sid);
}

/** This account's link folder, or null when no plain path can be made for it. */
export function linkFolderPath(programData: string | undefined, sid: string): string | null {
  if (!programData || !validSid(sid) || !plainPath(programData) || !path.win32.isAbsolute(programData)) return null;
  return path.win32.join(programData, `${LINK_FOLDER_PREFIX}${sid}`);
}

/** What the folder is, read by postgres.ts: through Node (the entries) and Windows' own ACL (the rest). */
export interface LinkFolderFacts {
  exists: boolean;
  /** The folder itself is a link: never used. */
  link: boolean;
  owner: string | null;
  /** Its permissions are its own, not inherited from ProgramData. */
  protectedAcl: boolean;
  /** Every SID an allow entry names, inherited ones included. */
  allowed: string[];
  children: { name: string; junction: boolean; target: string | null }[];
}

export type LinkRefusal = 'is-a-link' | 'foreign-owner' | 'inherits' | 'extra-access' | 'unexpected-entry';

export type LinkFolderVerdict =
  | { kind: 'absent' }
  /** Ours: `make` are missing, `replace` lead somewhere else or nowhere. */
  | { kind: 'ours'; make: LinkName[]; replace: LinkName[] }
  | { kind: 'refuse'; reason: LinkRefusal; detail: string };

/** One spelling of a Windows path for comparison: no `\\?\` prefix, no trailing separator, any case. */
export function samePathText(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * `wanted`: the target each link must lead to for this start. A link that is
 * not wanted this time is left as it is; it is checked again when it is.
 */
export function linkFolderVerdict(facts: LinkFolderFacts, sid: string, wanted: Partial<Record<LinkName, string>>): LinkFolderVerdict {
  if (!facts.exists) return { kind: 'absent' };
  if (facts.link) return { kind: 'refuse', reason: 'is-a-link', detail: 'the folder is itself a link' };
  if (facts.owner !== sid) return { kind: 'refuse', reason: 'foreign-owner', detail: `owned by ${facts.owner ?? 'nobody Windows could name'}` };
  if (!facts.protectedAcl) return { kind: 'refuse', reason: 'inherits', detail: 'its permissions are inherited' };
  const extra = facts.allowed.filter((s) => s !== sid && s !== SYSTEM_SID);
  if (extra.length > 0) return { kind: 'refuse', reason: 'extra-access', detail: `also open to ${[...new Set(extra)].join(', ')}` };
  const make: LinkName[] = [];
  const replace: LinkName[] = [];
  for (const child of facts.children) {
    const name = LINK_NAMES.find((n) => n === child.name.toLowerCase());
    if (!name || !child.junction) return { kind: 'refuse', reason: 'unexpected-entry', detail: `it holds ${child.name}, which Renaski did not make` };
  }
  for (const name of LINK_NAMES) {
    const target = wanted[name];
    if (target === undefined) continue;
    const child = facts.children.find((c) => c.name.toLowerCase() === name);
    if (!child) make.push(name);
    else if (child.target === null || !samePathText(child.target, target)) replace.push(name);
  }
  return { kind: 'ours', make, replace };
}

/** What the person reads when the junctions cannot be used. Nothing of the database has been made at that point. */
export function linkRefusalMessage(dataFolder: string, linkFolder: string, reason: LinkRefusal | 'no-folder' | 'not-made', detail?: string): string {
  const why =
    reason === 'no-folder'
      ? 'Windows gave no plain folder for its links'
      : reason === 'not-made'
        ? `its link folder ${linkFolder} could not be made safely`
        : `the folder ${linkFolder}, where Renaski keeps its links, is not one it can trust (${detail ?? reason})`;
  return (
    `Renaski cannot set up its database in ${dataFolder}: its name has characters the database cannot read on Windows, ` +
    `this disk keeps no short (8.3) name for it, and ${why}. Nothing was created or changed. ` +
    (reason === 'no-folder' || reason === 'not-made'
      ? 'Please report it.'
      : 'Renaski never changes or removes a folder it did not make: ask the computer\'s administrator to remove that folder, then start Renaski again.') +
    (detail && (reason === 'no-folder' || reason === 'not-made') ? ` (Windows said: ${detail.replace(/\s+/g, ' ').slice(0, 300)})` : '')
  );
}

/** `whoami /user /fo csv /nh`: the account's SID is the last field, plain ASCII whatever the name's letters. */
export function sidFromWhoami(stdout: string): string | null {
  const match = /"(S-1-[0-9-]+)"\s*$/m.exec(stdout.trim());
  return match && validSid(match[1]!) ? match[1]! : null;
}

const AclAnswerSchema = z.object({
  owner: z.string().nullable(),
  protected: z.boolean(),
  allow: z.union([z.array(z.string()), z.string(), z.null()]),
});

/** The ACL as PowerShell's ConvertTo-Json writes it (one entry comes back as a string, none as null). */
export function parseAclAnswer(json: string): Pick<LinkFolderFacts, 'owner' | 'protectedAcl' | 'allowed'> | null {
  try {
    const parsed = AclAnswerSchema.parse(JSON.parse(json));
    const allowed = parsed.allow === null ? [] : Array.isArray(parsed.allow) ? parsed.allow : [parsed.allow];
    return { owner: parsed.owner, protectedAcl: parsed.protected, allowed };
  } catch {
    return null;
  }
}
