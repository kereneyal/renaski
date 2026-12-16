/*
 * The owner's rights notice for the application icon (approved 2026-12-10; narrowed to the application icon only 2026-12-15). Pure: it decides
 * from the record and the bytes it is given, never reads the disk (`icon-io.ts` reads).
 *
 * It is a statement about the artwork, never a licence for the code and never a third-party
 * component. It binds to one icon: a changed `.icns` or a changed notice drops the binding.
 */
import { createHash } from 'node:crypto';

/** The approved wording, verbatim. Changing it needs a new owner approval and a new digest. */
export const ICON_RIGHTS_NOTICE_TEXT =
  "Renaski application icon / Copyright © 2026 Eyal Keren. All rights reserved. The Renaski application icon (the macOS application icon, Renaski.icns) is original project artwork owned by Eyal Keren. It may be distributed as part of unmodified official Renaski builds. The project's source-code licence does not grant permission to reuse, modify, redistribute separately, or use the application icon as a trademark without prior written permission from the owner. This notice covers the application icon only; it makes no statement about any other Renaski or Quantum Sphinx brand asset.";

/** The heading the notice carries inside the packaged notices. */
const ICON_RIGHTS_HEADING = "RENASKI APPLICATION ICON: OWNER'S RIGHTS NOTICE (not a licence)";

export const NOTICE_FILE = 'third-party/licenses/app-icon-rights.txt';

/** The `rightsNotice` block of desktop/icon/icon.json. */
export interface RightsNoticeRecord {
  file: string;
  sha256: string;
  boundTo: string;
  scope: string;
}

export interface RightsFacts {
  /** The record's `rightsNotice`; undefined when the record names none. */
  record: RightsNoticeRecord | undefined;
  /** The `.icns` the record names, as its bytes' digest on disk (null when missing). */
  icnsSha256OnDisk: string | null;
  /** The record's own `icnsSha256`. */
  recordIcnsSha256: string;
  /** The notice file's bytes, or null when it is missing. */
  noticeText: string | null;
  /** What the icon record approved (`approvedIconSha256`), undefined when the icon is not approved. */
  approvedIconSha256: string | undefined;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Every reason the notice does not bind to the icon. Empty means it does. */
export function rightsNoticeProblems(facts: RightsFacts): string[] {
  const out: string[] = [];
  const r = facts.record;
  if (!r) return ['the icon record names no rights notice (desktop/icon/icon.json: rightsNotice)'];
  if (r.file !== NOTICE_FILE) out.push(`the rights notice is not at ${NOTICE_FILE}`);
  if (facts.noticeText === null) out.push(`the rights notice file ${r.file} is missing`);
  else {
    if (sha256Hex(facts.noticeText) !== r.sha256) out.push('the rights notice file does not match its recorded digest');
    if (facts.noticeText !== `${ICON_RIGHTS_NOTICE_TEXT}\n`) out.push('the rights notice is not the approved wording');
  }
  if (r.boundTo !== facts.recordIcnsSha256) out.push('the rights notice is bound to an icon other than the recorded one');
  if (facts.icnsSha256OnDisk === null) out.push('the .icns the record names is missing');
  else if (facts.icnsSha256OnDisk !== r.boundTo) out.push('the .icns on disk is not the one the rights notice is bound to');
  if (facts.approvedIconSha256 !== r.boundTo) out.push('the icon is not the approved one the rights notice covers');
  if (!/\bonly\b/.test(r.scope)) out.push('the rights notice does not state that it covers the current icon only');
  return out;
}

/** The notice as it is written inside the packaged notices: its heading, its wording and the binding. */
export function rightsSection(r: RightsNoticeRecord): string {
  return [
    ICON_RIGHTS_HEADING,
    '',
    ICON_RIGHTS_NOTICE_TEXT,
    '',
    `Notice file: ${r.file} (SHA-256 ${r.sha256})`,
    `Bound to the application icon: Renaski.icns (SHA-256 ${r.boundTo})`,
    `Scope: ${r.scope}`,
    'This notice is not a licence for the code and not a third-party component.',
  ].join('\n');
}

/** True only when the packaged notices carry the section for this notice and this icon, verbatim. */
export function noticesCarryRights(noticesText: string, r: RightsNoticeRecord): boolean {
  return noticesText.includes(rightsSection(r));
}
