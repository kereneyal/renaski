/*
 * The Windows application icon's rights (pure). Renaski.ico is made by code from the
 * approved Renaski.icns (`ico.ts:icoFromIcns`) and holds nothing else; the owner's notice
 * for that icon is extended to it by a notice of its own, bound to both digests in
 * desktop/icon/windows-icon.json. The macOS notice and its binding are not touched.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { icoFromIcns } from './ico';
import { rightsSection, type RightsNoticeRecord } from './rights-notice';

/** The extension's wording, verbatim. Changing it needs the owner's approval and a new digest. */
const WINDOWS_ICON_RIGHTS_TEXT =
  'Renaski application icon for Windows. Renaski.ico, the Windows application icon, holds the same pictures as the Renaski application icon (Renaski.icns), unchanged: it is made from that file by code and holds nothing else. The owner\'s rights notice for the Renaski application icon (app-icon-rights.txt) applies to Renaski.ico in the same terms. This notice covers Renaski.ico only.';

export const WindowsIconRecordSchema = z.object({
  format: z.literal('renaski-windows-icon/1'),
  ico: z.literal('desktop/icon/Renaski.ico'),
  icoSha256: z.string().regex(/^[0-9a-f]{64}$/),
  derivedFrom: z.object({ icns: z.literal('desktop/icon/Renaski.icns'), icnsSha256: z.string().regex(/^[0-9a-f]{64}$/), how: z.string().min(10) }),
  rightsNotice: z.object({
    file: z.literal('third-party/licenses/app-icon-rights-windows.txt'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    extends: z.literal('third-party/licenses/app-icon-rights.txt'),
  }),
  approval: z.string().min(10),
});
export type WindowsIconRecord = z.infer<typeof WindowsIconRecordSchema>;

export interface WindowsIconFacts {
  ico: Buffer;
  icns: Buffer;
  noticeText: string | null;
  /** The digest the macOS rights notice is bound to (icon.json `rightsNotice.boundTo`). */
  approvedIcnsSha256: string;
}

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** Every reason the extension does not hold. Empty means Renaski.ico is covered. */
export function windowsIconRightsProblems(record: WindowsIconRecord, facts: WindowsIconFacts): string[] {
  const out: string[] = [];
  if (record.derivedFrom.icnsSha256 !== facts.approvedIcnsSha256) out.push('the .ico record names an .icns other than the approved one');
  if (sha256(facts.icns) !== record.derivedFrom.icnsSha256) out.push('the .icns on disk is not the one the .ico was made from');
  if (sha256(facts.ico) !== record.icoSha256) out.push('Renaski.ico on disk is not the recorded one');
  if (!icoFromIcns(facts.icns).equals(facts.ico)) out.push('Renaski.ico is not made from the approved .icns alone');
  if (facts.noticeText === null) out.push('the Windows icon notice is missing');
  else {
    if (facts.noticeText !== `${WINDOWS_ICON_RIGHTS_TEXT}\n`) out.push('the Windows icon notice is not the approved wording');
    if (sha256(facts.noticeText) !== record.rightsNotice.sha256) out.push('the Windows icon notice does not match its recorded digest');
  }
  return out;
}

/**
 * The section the Windows notices print: the owner's notice for the icon, then its extension to Renaski.ico.
 * Only for a record that holds (`windowsIconRightsProblems` empty): the caller asks first.
 */
export function windowsIconRightsSection(record: WindowsIconRecord, macRights: RightsNoticeRecord): string {
  return [
    rightsSection(macRights),
    '',
    WINDOWS_ICON_RIGHTS_TEXT,
    `Notice file: ${record.rightsNotice.file} (SHA-256 ${record.rightsNotice.sha256})`,
    `Bound to the Windows application icon: Renaski.ico (SHA-256 ${record.icoSha256}), made from Renaski.icns (SHA-256 ${record.derivedFrom.icnsSha256})`,
  ].join('\n');
}
