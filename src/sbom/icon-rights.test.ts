import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { ICON_RIGHTS_NOTICE_TEXT, NOTICE_FILE, noticesCarryRights, rightsSection, sha256Hex, type RightsNoticeRecord } from '../brand/rights-notice';
import { buildInventory } from './inventory';
import { buildNotices } from './notices';
import { toCycloneDx } from './cyclonedx';

const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

const ICON_BYTES = 'renaski icon';
const ICON = createHash('sha256').update(ICON_BYTES).digest('hex');
const NOTICE = `${ICON_RIGHTS_NOTICE_TEXT}\n`;
const rights = (over: Partial<RightsNoticeRecord> = {}): RightsNoticeRecord => ({
  file: NOTICE_FILE,
  sha256: sha256Hex(NOTICE),
  boundTo: ICON,
  scope: 'the current application icon only (desktop/icon/Renaski.icns); a new or changed icon needs its own approval and a new record',
  ...over,
});

/** An app folder with its own package.json and the icon bytes; nothing else, so every other check stays out of the way. */
function appWith(iconBytes: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-icon-rights-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'Contents', 'Resources', 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Contents', 'Resources', 'app', 'package.json'), JSON.stringify({ name: 'renaski', version: '9.9.9', license: 'MIT', author: 'someone' }));
  fs.writeFileSync(path.join(root, 'Contents', 'Resources', 'icon.icns'), iconBytes);
  return root;
}

const iconFinding = (inv: ReturnType<typeof buildInventory>): string[] =>
  inv.findings.filter((f) => f.component === 'asset:app-icon').map((f) => f.code);

test('an approved icon whose rights notice is bound to it closes the owner-declared review, and the SBOM names the notice', () => {
  const inv = buildInventory(appWith(ICON_BYTES), { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights() });
  assert.ok(!iconFinding(inv).includes('icon-owner-declared'), iconFinding(inv).join(','));
  const notes = inv.components.find((c) => c.ref === 'asset:app-icon')!.notes.join('\n');
  assert.ok(notes.includes(NOTICE_FILE) && notes.includes(sha256Hex(NOTICE)), notes);
  assert.ok(notes.includes(ICON), 'the icon digest is named');
});

test('without the notice the owner-declared review stays open', () => {
  const inv = buildInventory(appWith(ICON_BYTES), { arch: 'arm64', approvedIconSha256: ICON });
  assert.ok(iconFinding(inv).includes('icon-owner-declared'));
});

test('a notice bound to a different icon digest than the package carries does not close the review', () => {
  const inv = buildInventory(appWith(ICON_BYTES), { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights({ boundTo: sha256Hex('another icon') }) });
  const f = inv.findings.find((x) => x.component === 'asset:app-icon' && x.code === 'icon-owner-declared');
  assert.ok(f, 'the review stays open');
  assert.match(f!.message, /different icon/);
});

test('a changed icon in the package does not match an approved notice and no review is closed', () => {
  const inv = buildInventory(appWith('a different icon'), { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights() });
  assert.ok(iconFinding(inv).includes('icon-provenance'));
  assert.ok(!iconFinding(inv).includes('icon-owner-declared'));
});

test('the packaged notices carry the rights section only when it is passed; the check then refuses a notice that is not packaged', () => {
  const app = appWith(ICON_BYTES);
  const inv = buildInventory(app, { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights() });
  const withRights = buildNotices(inv, () => null, rights()).text;
  assert.ok(withRights.includes(rightsSection(rights())));
  assert.equal(noticesCarryRights(withRights, rights()), true);
  const without = buildNotices(inv, () => null).text;
  assert.equal(noticesCarryRights(without, rights()), false, 'a notice that is not packaged is refused');
});

test('the rights section is not a licence text: it sits outside the components and says so', () => {
  const text = rightsSection(rights());
  assert.match(text, /not a licence for the code and not a third-party component/);
  assert.match(text, /Notice file: third-party\/licenses\/app-icon-rights\.txt/);
});

test('with the verified rights section, the icon is not listed as a licence text the package lacks', () => {
  const inv = buildInventory(appWith(ICON_BYTES), { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights() });
  assert.ok(buildNotices(inv, () => null, rights()).missing.includes('asset:app-icon') === false);
  assert.ok(buildNotices(inv, () => null).missing.includes('asset:app-icon'), 'without the notice it is still missing');
});

test('the CycloneDX file names the icon, its notice file, the notice digest and the basis', () => {
  const inv = buildInventory(appWith(ICON_BYTES), { arch: 'arm64', approvedIconSha256: ICON, iconRights: rights() });
  const cdx = JSON.parse(toCycloneDx(inv)) as { components: { 'bom-ref': string; properties: { name: string; value: string }[] }[] };
  const icon = cdx.components.find((c) => c['bom-ref'] === 'asset:app-icon')!;
  const v = icon.properties.find((p) => p.name === 'renaski:owner-rights-notice')?.value ?? '';
  assert.ok(v.includes(NOTICE_FILE) && v.includes(sha256Hex(NOTICE)) && v.includes(ICON) && v.includes('only'), v);
});
