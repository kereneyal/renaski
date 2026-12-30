import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Isolated 3-process smoke check for `deletionToken` restart persistence
 * against the native secret store (`keychain` on macOS or `sealed` DPAPI on Windows).
 *
 * Usage:
 *   npx tsx scripts/telemetry-sealed-smoke.ts
 *
 * Never touches real user data or production Keychain/DPAPI items.
 */
const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'renaski-token-smoke-'));
const storeKind = process.platform === 'win32' ? 'sealed' : 'keychain';
const installId = '11111111-1111-4111-8111-111111111111';
const sampleToken = 'smoke-test-token-do-not-use-0123456789abcdef';

const baseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  APPLYPACK_DATA_DIR: tmpDir,
  APPLYPACK_SECRET_STORE: storeKind,
  APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-SmokeTest-Telemetry',
};

function runStep(code: string): void {
  const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  const res = spawnSync(tsxBin, ['-e', code], {
    env: baseEnv,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    throw new Error(`Smoke step failed with exit code ${res.status ?? 'unknown'}`);
  }
}

try {
  runStep(`
    import { saveDeletionToken } from './src/telemetry/deletion-store.ts';
    (async () => { await saveDeletionToken('${installId}', '${sampleToken}'); })();
  `);

  runStep(`
    import assert from 'node:assert/strict';
    import { getDeletionToken, deleteDeletionToken } from './src/telemetry/deletion-store.ts';
    (async () => {
      const got = await getDeletionToken('${installId}');
      assert.equal(got, '${sampleToken}');
      await deleteDeletionToken('${installId}');
    })();
  `);

  runStep(`
    import assert from 'node:assert/strict';
    import { getDeletionToken } from './src/telemetry/deletion-store.ts';
    (async () => {
      const afterDel = await getDeletionToken('${installId}');
      assert.equal(afterDel, null);
    })();
  `);

  assert.ok(true);
  console.log(`PASS: deletionToken persisted across 3 processes using ${storeKind} store.`);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
