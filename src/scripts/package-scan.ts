// `npm run package:scan -- --dir <payload or artifact> [--manifest <file>] [--checksums <file>] [--synthetic-terms "<a>, <b>"] [--allow-link <path>=<target>]`
//
// The package gate (ADR 1064): every file under --dir, every member of every
// archive it can open, checked for forbidden paths, credentials, a developer's
// home folder, a real database password and private terms. Exit 0 clean, 1
// blocked, 2 not performed — no terms, or the scan itself failed. Prints paths
// and rules only, never a matched value, never a term.
//
// Personal terms are read on the person's own machine only, from
// PRIVACY_GUARD_TERMS / PRIVACY_GUARD_TERMS_FILE / .privacy-terms as
// `npm run privacy:scan` reads them, and are hashed in memory for the run. They
// never go to CI. CI passes --synthetic-terms (invented words) instead: that
// proves the gate runs, and its "clean" is never a release clearance.

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { termMatcher } from '../packaging/private-terms';
import { checksumLines, describeGate, scanPackage } from '../packaging/scan';
import { readTree, type AllowedLink } from '../packaging/tree';
import { parseTerms } from '../privacy/guard';
import { loadPrivateTerms } from '../privacy/terms-source';

const NOT_PERFORMED = 2;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const dir = arg('dir');
  if (!dir) {
    process.stderr.write('Usage: npm run package:scan -- --dir <folder or file> [--manifest <file>] [--checksums <file>] [--synthetic-terms "<a>, <b>"]\n');
    return NOT_PERFORMED;
  }
  const synthetic = arg('synthetic-terms');
  const terms = synthetic !== undefined ? parseTerms(synthetic) : loadPrivateTerms().terms;
  // `--allow-link Applications=/Applications`: the one absolute link a disk image carries, matched whole.
  const allowed: AllowedLink[] = process.argv.flatMap((a, i) => (a === '--allow-link' ? [process.argv[i + 1] ?? ''] : [])).map((spec) => {
    const [linkPath, ...target] = spec.split('=');
    return { path: linkPath ?? '', target: target.join('=') };
  });
  const { files, links, problems } = readTree(path.resolve(dir), allowed);
  const result = scanPackage(files, termMatcher(terms), problems, synthetic !== undefined ? 'synthetic' : 'personal', links);

  const manifestOut = arg('manifest');
  if (manifestOut) {
    const totalBytes = result.manifest.filter((e) => !e.path.includes('!/')).reduce((sum, e) => sum + e.size, 0);
    const body = {
      format: 'renaski-package-manifest/1',
      status: result.status,
      termSource: result.termSource,
      findings: result.findings.length,
      files: result.manifest.length,
      totalBytes,
      entries: result.manifest,
    };
    writeFileSync(manifestOut, `${JSON.stringify(body, null, 2)}\n`);
  }
  const checksumsOut = arg('checksums');
  if (checksumsOut) writeFileSync(checksumsOut, checksumLines(result.manifest));

  process.stdout.write(`${describeGate(result)}\n`);
  return result.status === 'clean' ? 0 : result.status === 'blocked' ? 1 : NOT_PERFORMED;
}

try {
  process.exit(main());
} catch (err) {
  // A scan that did not finish is never a pass.
  process.stderr.write(`Package gate NOT PASSED: the scan did not finish (${err instanceof Error ? err.message : String(err)}).\n`);
  process.exit(NOT_PERFORMED);
}
