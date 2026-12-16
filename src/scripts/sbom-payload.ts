// `npm run sbom:payload -- --app <Renaski.app> --arch arm64|x64 --out <new folder> [--strict]`
//
// The SBOM and the third-party notices of a finished package (ADR 1064, P3-0),
// made by reading the package, not the lockfile: sbom.cdx.json (CycloneDX 1.5),
// third-party-licenses.txt and sbom-report.json (coverage and findings). Nothing
// is run, uploaded or written outside --out. Exit 0 unless --strict is given and
// a blocker finding stands (an unclaimed file, an unknown or denied licence, a
// native component redistributed without its licence text).
import fs from 'node:fs';
import path from 'node:path';
import { readIconState } from '../brand/icon-io';
import { toCycloneDx } from '../sbom/cyclonedx';
import { buildInventory } from '../sbom/inventory';
import { buildNotices } from '../sbom/notices';
import { loadLgplSources, loadSourceArchives, loadThirdParty } from '../sbom/third-party-io';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const app = arg('app');
  const arch = arg('arch');
  const out = arg('out');
  if (!app || !out || (arch !== 'arm64' && arch !== 'x64')) {
    process.stderr.write('Usage: npm run sbom:payload -- --app <Renaski.app> --arch arm64|x64 --out <new folder> [--strict]\n');
    return 2;
  }
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    process.stderr.write('--out must be a new or empty folder.\n');
    return 2;
  }
  const root = path.resolve(app);
  const thirdParty = loadThirdParty(path.resolve(__dirname, '..', '..'));
  const icon = readIconState(path.resolve(__dirname, '..', '..'));
  const repo = path.resolve(__dirname, '..', '..');
  const lgplPins = loadLgplSources(repo, thirdParty.index);
  const inventory = buildInventory(root, { arch, thirdParty: thirdParty.index, approvedIconSha256: icon.approvedSha256, iconRights: icon.rights, lgplSources: lgplPins });
  const notices = buildNotices(inventory, thirdParty.readText(root), icon.rights, loadSourceArchives(repo, lgplPins));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'sbom.cdx.json'), toCycloneDx(inventory));
  fs.writeFileSync(path.join(out, 'third-party-licenses.txt'), notices.text);
  const byStatus: Record<string, number> = {};
  for (const c of inventory.components) byStatus[c.license.status] = (byStatus[c.license.status] ?? 0) + 1;
  const report = {
    arch,
    files: inventory.fileCount,
    components: inventory.components.length,
    unclaimedFiles: inventory.unclaimed,
    phantomComponents: inventory.phantom,
    licenseStatus: byStatus,
    noticesMissing: notices.missing,
    noticesReconstructed: notices.reconstructed,
    findings: inventory.findings,
  };
  fs.writeFileSync(path.join(out, 'sbom-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  const blockers = inventory.findings.filter((f) => f.level === 'blocker').length;
  const review = inventory.findings.filter((f) => f.level === 'review').length;
  process.stdout.write(`${inventory.components.length} components, ${inventory.fileCount} files, ${inventory.unclaimed.length} unclaimed, ${blockers} blocker(s), ${review} to review\n`);
  return process.argv.includes('--strict') && blockers > 0 ? 1 : 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`SBOM not made: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
