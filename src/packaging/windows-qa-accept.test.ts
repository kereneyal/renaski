import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { newBackupKey, sealBackup } from '../backup/format';

/*
 * The Windows acceptance script (desktop/scripts/windows-qa-accept.ps1) cannot run here, so its honesty rules
 * are held as text (corrections of 2026-12-28, docs/desktop-release/windows-qa-corrections-2026-12-28.md):
 * a person's yes is an ANSWER, never a PASS; SmartScreen is NOT TESTED on a file that was never downloaded;
 * the restore the installed app cannot do is NOT TESTED, never asked; and the backup header it reads is the
 * one src/backup/format.ts writes.
 */

const root = path.resolve(__dirname, '..', '..');
const script = fs.readFileSync(path.join(root, 'desktop', 'scripts', 'windows-qa-accept.ps1'), 'utf8');

function fn(name: string): string {
  const start = script.indexOf(`function ${name}(`) >= 0 ? script.indexOf(`function ${name}(`) : script.indexOf(`function ${name} {`);
  assert.ok(start >= 0, `function ${name} is in the script`);
  const next = script.indexOf('\nfunction ', start + 1);
  return script.slice(start, next < 0 ? undefined : next);
}

test('a yes from the person is an ANSWER line and never calls Pass', () => {
  const ask = fn('Ask');
  assert.doesNotMatch(ask, /\bPass\b/);
  assert.match(ask, /ANSWER/);
});

test('SmartScreen is not tested on an installer without a downloaded-from-the-internet mark', () => {
  const check = fn('SmartScreenCheck');
  assert.match(script, /ZoneId=3/);
  assert.match(check, /if \(-not \$fromInternet\) \{ NotTested 'smartscreen'/);
  // The only place the question is put is behind that check.
  assert.equal(script.match(/Ask 'smartscreen'/g)?.length, 1);
  assert.ok(check.includes("Ask 'smartscreen'"));
});

test('restore is not asked of the installed app, which has no control for it', () => {
  assert.doesNotMatch(script, /Ask 'run13-backup'/);
  assert.doesNotMatch(script, /make a backup\. Then add one job/);
  assert.match(script, /NotTested 'run13-restore'/);
});

test('a run with an untested part is never reported as passed, and exits 2', () => {
  const result = fn('Result');
  assert.match(result, /NOT COMPLETE/);
  assert.match(fn('ExitCode'), /NotTested\.Count -gt 0\) \{ return 2 \}/);
  assert.doesNotMatch(script, /exit \(\[int\]\(\$script:Failed\.Count -gt 0\)\)/);
});

test('a cancelled setup is checked for what issue #314 removed, by measurement', () => {
  const intact = fn('InstallIntact');
  for (const part of ['Renaski.exe', 'resources\\app.asar', 'CurrentVersion\\Uninstall']) assert.ok(intact.includes(part), part);
  const after = script.indexOf("Ask 'run8-setup-while-open'");
  assert.ok(after > 0 && script.indexOf("Stop-Run 'run8-intact-after-cancel'", after) > after);
});

test('the backup header the script reads is the one format.ts writes', () => {
  const file = sealBackup(
    [{ name: 'job', rows: [{ id: 1 }, { id: 2 }] }, { name: 'company', rows: [{ id: 1 }] }],
    { schema: 'test', createdAt: new Date('2026-12-28T00:00:00Z') },
    newBackupKey(),
  );
  // What Read-BackupHeader does: six bytes of magic, a big-endian u32, then that many bytes of JSON.
  assert.equal(file.subarray(0, 6).toString('ascii'), 'JCBK1\n');
  assert.ok(fn('Read-BackupHeader').includes('"JCBK1`n"'));
  const length = file.readUInt32BE(6);
  assert.ok(length > 0 && length < 4 * 1024 * 1024, 'under the 4MB the script accepts');
  const header = JSON.parse(file.subarray(10, 10 + length).toString('utf8')) as { tables: { name: string; rows: number }[] };
  assert.equal(header.tables.find((t) => t.name === 'job')?.rows, 2);
  assert.match(fn('JobRows'), /\$_\.name -eq 'job'/);
});
