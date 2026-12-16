import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_RIGHTS_NOTICE_TEXT,
  NOTICE_FILE,
  noticesCarryRights,
  rightsNoticeProblems,
  rightsSection,
  sha256Hex,
  type RightsFacts,
  type RightsNoticeRecord,
} from './rights-notice';

const ICON = '1822f32801ce9bd9667252cfb27ef1ea4c33e88fe450123a1cc34bdca00948a2';
const NOTICE = `${ICON_RIGHTS_NOTICE_TEXT}\n`;

const record = (over: Partial<RightsNoticeRecord> = {}): RightsNoticeRecord => ({
  file: NOTICE_FILE,
  sha256: sha256Hex(NOTICE),
  boundTo: ICON,
  scope: 'the current application icon only (desktop/icon/Renaski.icns); a new or changed icon needs its own approval and a new record',
  ...over,
});

function facts(over: Partial<RightsFacts> = {}): RightsFacts {
  return { record: record(), icnsSha256OnDisk: ICON, recordIcnsSha256: ICON, noticeText: NOTICE, approvedIconSha256: ICON, ...over };
}

test('the approved wording is the one the owner gave, verbatim', () => {
  assert.equal(
    ICON_RIGHTS_NOTICE_TEXT,
    "Renaski application icon / Copyright © 2026 Eyal Keren. All rights reserved. The Renaski application icon (the macOS application icon, Renaski.icns) is original project artwork owned by Eyal Keren. It may be distributed as part of unmodified official Renaski builds. The project's source-code licence does not grant permission to reuse, modify, redistribute separately, or use the application icon as a trademark without prior written permission from the owner. This notice covers the application icon only; it makes no statement about any other Renaski or Quantum Sphinx brand asset.",
  );
});

test('a complete, matching notice binds: no problem', () => {
  assert.deepEqual(rightsNoticeProblems(facts()), []);
});

test('a missing notice record is refused', () => {
  assert.ok(rightsNoticeProblems(facts({ record: undefined })).some((p) => p.includes('names no rights notice')));
});

test('a missing notice file is refused', () => {
  assert.ok(rightsNoticeProblems(facts({ noticeText: null })).some((p) => p.includes('is missing')));
});

test('a notice whose digest differs from the record is refused', () => {
  assert.ok(rightsNoticeProblems(facts({ record: record({ sha256: sha256Hex('other') }) })).some((p) => p.includes('recorded digest')));
});

test('a notice whose wording was changed is refused, even when the record digest was updated to match', () => {
  const changed = NOTICE.replace('Eyal Keren', 'Someone Else');
  const problems = rightsNoticeProblems(facts({ noticeText: changed, record: record({ sha256: sha256Hex(changed) }) }));
  assert.ok(problems.some((p) => p.includes('not the approved wording')), problems.join('\n'));
});

test('a changed icon on disk drops the binding', () => {
  assert.ok(rightsNoticeProblems(facts({ icnsSha256OnDisk: sha256Hex('another icon') })).some((p) => p.includes('.icns on disk')));
  assert.ok(rightsNoticeProblems(facts({ icnsSha256OnDisk: null })).some((p) => p.includes('is missing')));
});

test('a notice bound to a different icon digest is refused', () => {
  const other = sha256Hex('another icon');
  assert.ok(rightsNoticeProblems(facts({ record: record({ boundTo: other }) })).some((p) => p.includes('bound to an icon other')));
});

test('an icon the record does not approve is refused', () => {
  assert.ok(rightsNoticeProblems(facts({ approvedIconSha256: undefined })).some((p) => p.includes('not the approved one')));
});

test('a scope that does not say "only" is refused', () => {
  assert.ok(rightsNoticeProblems(facts({ record: record({ scope: 'all icons' }) })).some((p) => p.includes('current icon only')));
});

test('the packaged notices carry the section for this notice and this icon; without it they do not', () => {
  const r = record();
  const packaged = `Third-party notices\n\n${rightsSection(r)}\n\nCOMPONENTS\n`;
  assert.equal(noticesCarryRights(packaged, r), true);
  assert.equal(noticesCarryRights('Third-party notices\n\nCOMPONENTS\n', r), false, 'a notice that is not packaged is refused');
  assert.equal(noticesCarryRights(packaged, record({ boundTo: sha256Hex('another icon') })), false, 'a section for another icon does not count');
  assert.equal(noticesCarryRights(packaged, record({ sha256: sha256Hex('other') })), false, 'a section for another notice digest does not count');
});
