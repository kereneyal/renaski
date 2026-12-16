// `npm run package:verify -- --dmg <file> --checksums <SHA256SUMS> --manifest <manifest-dmg.json | manifest-app.json> [--synthetic-terms "<a>, <b>"]`
//
// Before a disk image is installed (ADR 1064, P1-5): its SHA-256 is the one the
// build recorded, the system's own `hdiutil verify` accepts it, and the
// Renaski.app inside — mounted read-only, never opened — equals the manifest
// the build wrote, entry by entry, and passes the privacy gate again. Exit 0
// verified, 1 something differs or is blocked, 2 not performed. Prints paths and
// rules only. Reads only; nothing is mounted writable and nothing is installed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { termMatcher } from '../packaging/private-terms';
import { describeGate, scanPackage, type ManifestEntry } from '../packaging/scan';
import { readTree } from '../packaging/tree';
import { checksumFor, compareManifests, identical } from '../packaging/verify';
import { parseTerms } from '../privacy/guard';
import { loadPrivateTerms } from '../privacy/terms-source';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function main(): number {
  const dmg = arg('dmg');
  const checksums = arg('checksums');
  const manifestFile = arg('manifest');
  if (!dmg || !checksums || !manifestFile) {
    process.stderr.write('Usage: npm run package:verify -- --dmg <file> --checksums <SHA256SUMS> --manifest <manifest json>\n');
    return 2;
  }
  const synthetic = arg('synthetic-terms');
  const terms = synthetic !== undefined ? parseTerms(synthetic) : loadPrivateTerms().terms;

  const listed = checksumFor(fs.readFileSync(checksums, 'utf8'), path.basename(dmg));
  const actual = createHash('sha256').update(fs.readFileSync(dmg)).digest('hex');
  if (!listed) {
    say(`NOT VERIFIED: ${path.basename(dmg)} is not in the checksums file.`);
    return 1;
  }
  if (listed !== actual) {
    say(`NOT VERIFIED: the disk image's SHA-256 is not the one the build recorded.`);
    return 1;
  }
  say('ok  the disk image is the file the build recorded (SHA-256)');
  try {
    execFileSync('hdiutil', ['verify', dmg], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch {
    say('NOT VERIFIED: the system could not verify the disk image.');
    return 1;
  }
  say('ok  hdiutil verify accepts it');

  const expected = (JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { entries: ManifestEntry[] }).entries.filter((x) => x.path.startsWith('Renaski.app/'));
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-verify-'));
  try {
    execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, dmg], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch {
    fs.rmSync(mount, { recursive: true, force: true });
    say('NOT VERIFIED: the disk image could not be mounted read-only.');
    return 1;
  }
  try {
    const names = fs.readdirSync(mount).sort().join('|');
    if (names !== 'Applications|Renaski.app') {
      say('NOT VERIFIED: the disk image holds more or less than Renaski.app and Applications.');
      return 1;
    }
    const tree = readTree(mount, [{ path: 'Applications', target: '/Applications' }]);
    const result = scanPackage(tree.files, termMatcher(terms), tree.problems, synthetic !== undefined ? 'synthetic' : 'personal', tree.links);
    say(describeGate(result));
    if (result.status !== 'clean') return result.status === 'blocked' ? 1 : 2;
    const diff = compareManifests(expected, result.manifest, 'Renaski.app/');
    if (!identical(diff)) {
      say(`NOT VERIFIED: the app on the disk image differs from the build's manifest: ${diff.changed.length} changed, ${diff.missing.length} missing, ${diff.extra.length} extra.`);
      for (const p of [...diff.changed, ...diff.missing, ...diff.extra].slice(0, 5)) say(`  ${p}`);
      return 1;
    }
    say(`ok  the app equals the build's manifest (${expected.length} entries)`);
    return 0;
  } finally {
    try {
      execFileSync('hdiutil', ['detach', mount], { stdio: ['ignore', 'ignore', 'ignore'] });
    } catch {
      /* the mount point goes away with the next detach */
    }
    fs.rmSync(mount, { recursive: true, force: true });
  }
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`NOT PERFORMED: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
