import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { approvedIconSha256, ICON_PROVENANCE_PATH, iconRecordProblems, iconRights, type IconRecord } from './icon';
import { NOTICE_FILE, rightsNoticeProblems, type RightsNoticeRecord } from './rights-notice';

/*
 * The application icon as it stands in a checkout (ADR 1064, icon addendum): the
 * record, the digests of the files it names, the owner's confirmation, and what
 * is wrong. Reads files only. The build, the SBOM and the release gates all ask
 * this one function, so they cannot disagree about which icon is Renaski's.
 */

const ICON_RECORD_PATH = path.join('desktop', 'icon', 'icon.json');

export interface IconState {
  /** The `.icns` a build uses, absolute. */
  icnsPath: string;
  /** Its digest when record, files and rights agree; otherwise undefined. */
  approvedSha256: string | undefined;
  problems: string[];
  /** The owner's rights notice bound to this icon, when it verifies; otherwise undefined. */
  rights: RightsNoticeRecord | undefined;
  rightsProblems: string[];
}

export function readIconState(root: string): IconState {
  const shaOf = (rel: string): string | null => {
    const file = path.join(root, rel);
    return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
  };
  const recordFile = path.join(root, ICON_RECORD_PATH);
  if (!fs.existsSync(recordFile)) return { icnsPath: '', approvedSha256: undefined, problems: ['there is no icon record (desktop/icon/icon.json)'], rights: undefined, rightsProblems: ['there is no icon record'] };
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as IconRecord;
  const provenance = path.join(root, ICON_PROVENANCE_PATH);
  const facts = {
    sourceSha256: shaOf(record.source),
    icnsSha256: shaOf(record.icns),
    previewSha256: shaOf(record.preview),
    rightsEstablished: fs.existsSync(provenance) && iconRights(fs.readFileSync(provenance, 'utf8')).established,
  };
  const approved = approvedIconSha256(record, facts);
  const noticeRecord = (record as IconRecord & { rightsNotice?: RightsNoticeRecord }).rightsNotice;
  const noticeFile = path.join(root, noticeRecord?.file ?? NOTICE_FILE);
  const rightsProblems = rightsNoticeProblems({
    record: noticeRecord,
    icnsSha256OnDisk: facts.icnsSha256,
    recordIcnsSha256: record.icnsSha256,
    noticeText: fs.existsSync(noticeFile) ? fs.readFileSync(noticeFile, 'utf8') : null,
    approvedIconSha256: approved,
  });
  const rights = rightsProblems.length === 0 ? noticeRecord : undefined;
  return { icnsPath: path.join(root, record.icns), approvedSha256: approved, problems: iconRecordProblems(record, facts), rights, rightsProblems };
}
