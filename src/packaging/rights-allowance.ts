import { ICON_RIGHTS_NOTICE_TEXT, rightsSection, type RightsNoticeRecord } from '../brand/rights-notice';

/*
 * Where the owner's approved rights notice for the icon is packaged, line by line (ADR 1064, icon addendum). Pure.
 *
 * The notice names its owner, so a personal-terms scan of the package finds it. Those lines, and only those, are
 * approved: each at one exact path in Renaski.app, as one exact line of one block that occurs once in that file, and
 * only while the icon record's rights notice verifies (`readIconState(...).rights`, which is undefined otherwise).
 * The terms themselves are never named here: the gate approves a line of approved material, never a term. The same
 * term anywhere else, on any other line, in any other file or inside an archive still blocks (packaging/scan.ts).
 */

/** A line on which a private term is expected, because it is approved material at an exact place in the package. */
export interface ApprovedTermLine {
  /** The path relative to Renaski.app. Matched as it is or under `Renaski.app/`: never as a suffix, never inside an archive. */
  path: string;
  /** The text that must occur exactly once in the file, starting and ending on a line boundary. */
  block: string;
  /** The line of the block on which a term is approved: a whole line of it, exactly once. */
  line: string;
  /** What the line is, for the person reading the gate's report. */
  why: string;
}

/** The compiled module the application carries for `src/brand/rights-notice.ts`. */
export const RIGHTS_MODULE_IN_APP = 'Contents/Resources/app/dist/brand/rights-notice.js';
/** The third-party notices the build writes into the application, with the rights section in them. */
export const NOTICES_IN_APP = 'Contents/Resources/licenses/THIRD_PARTY_NOTICES.txt';

/** The line the TypeScript compiler writes for the approved wording (CommonJS, as `npm run build` emits it). */
export const rightsModuleLine = (): string => `exports.ICON_RIGHTS_NOTICE_TEXT = ${JSON.stringify(ICON_RIGHTS_NOTICE_TEXT)};`;

/**
 * The approved lines of the owner's rights notice, for a record that verifies. None when there is no verified
 * record: then every line with a term blocks, as before this allowance existed.
 */
export function approvedRightsLines(rights: RightsNoticeRecord | undefined): ApprovedTermLine[] {
  if (!rights) return [];
  const moduleLine = rightsModuleLine();
  return [
    { path: RIGHTS_MODULE_IN_APP, block: moduleLine, line: moduleLine, why: "the owner's approved icon rights notice, as the app's compiled module carries it" },
    { path: NOTICES_IN_APP, block: rightsSection(rights), line: ICON_RIGHTS_NOTICE_TEXT, why: "the owner's approved icon rights notice, in its section of the packaged notices" },
  ];
}

/**
 * The 1-based line of `text` on which `a` approves a term, or null when it approves none there: another path, the
 * block missing or there more than once, not on line boundaries, or its line not a single whole line of it.
 */
export function approvedLineNumber(path: string, text: string, a: ApprovedTermLine): number | null {
  if (path !== a.path && path !== `Renaski.app/${a.path}`) return null;
  const at = text.indexOf(a.block);
  if (at < 0 || a.block.length === 0 || text.indexOf(a.block, at + 1) >= 0) return null;
  const end = at + a.block.length;
  if ((at > 0 && text[at - 1] !== '\n') || (end < text.length && text[end] !== '\n')) return null;
  const lines = a.block.split('\n');
  const index = lines.indexOf(a.line);
  if (index < 0 || lines.lastIndexOf(a.line) !== index) return null;
  return text.slice(0, at).split('\n').length + index;
}
