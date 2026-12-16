// `npm run secrets:scan` — every file git tracks, read for credential shapes
// (ADR 1011). Prints the file, the line and the kind, never the value, and
// exits 1 on a finding. CI runs it on every push.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { scanText, secretFileName, type SecretFinding } from '../secret-scan';

/** Larger files are data or vendored builds, never hand-written configuration. */
const MAX_BYTES = 2 * 1024 * 1024;
/** Vendored builds pinned by hash (ADR 0059): third-party code, not ours to edit. */
const SKIP_PREFIXES = ['src/web/public/vendor/', 'site/public/demo/vendor/'];

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((p) => p !== '');
}

function main(): void {
  const findings: SecretFinding[] = [];
  let read = 0;
  for (const path of trackedFiles()) {
    if (secretFileName(path)) {
      findings.push({ path, line: 0, kind: 'environment file' });
      continue;
    }
    if (SKIP_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      continue; // deleted in the working tree
    }
    if (size > MAX_BYTES) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue; // binary
    read += 1;
    findings.push(...scanText(path, bytes.toString('utf8')));
  }
  for (const f of findings) process.stdout.write(`${f.path}:${f.line}  ${f.kind}\n`);
  process.stdout.write(`secret scan: ${read} files read, ${findings.length} finding(s)\n`);
  process.exit(findings.length > 0 ? 1 : 0);
}

main();
