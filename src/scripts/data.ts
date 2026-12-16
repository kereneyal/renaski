import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../db';
import { dataDirFor } from '../local/data-dir';
import { dumpDatabase, eraseDatabase } from '../backup/database';
import { ERASE_WORD, confirmsErase, exportFile, exportFileName } from '../backup/lifecycle';
import { recordEvent } from '../audit/store';
import { secretStore } from '../secrets/store';
import { SECRET_ACCOUNTS } from '../secrets/vault';
import { BACKUP_KEY_ACCOUNT } from '../backup/key';

/*
 * The readable export and the full deletion (ADR 1018):
 *
 *   npm run data -- --export [--out <file>]   every table, in the clear, as JSON
 *   npm run data -- --erase DELETE            empties every table (not the migration ledger)
 *   npm run data -- --erase DELETE --files    …and deletes the backups, snapshots and exports in the data folder
 *   npm run data -- --erase DELETE --secrets  …and removes this app's keys from the secret store
 *
 * Erase with only the database up (`npm run db`), as a restore is run.
 */

const say = (line = '') => process.stdout.write(`${line}\n`);

function fail(message: string): never {
  process.stderr.write(`\n${message}\n\n`);
  process.exit(1);
}

function argAfter(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function exportAll(out: string | undefined): Promise<void> {
  const now = new Date();
  const file = out ?? path.join(dataDirFor(process.platform, process.env, os.homedir()), 'exports', exportFileName(now));
  const body = exportFile(await dumpDatabase(prisma), now);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(body, null, 1), { mode: 0o600 });
  await recordEvent({ actor: 'user', action: 'data.exported', details: { tables: body.tables.length, via: 'cli' } });
  say(`Export written: ${file}`);
  say(`  ${body.tables.length} tables, ${body.tables.reduce((n, t) => n + t.rows.length, 0)} rows. It is not encrypted: keep it somewhere private.`);
}

async function erase(withFiles: boolean, withSecrets: boolean): Promise<void> {
  const rows = await eraseDatabase(prisma);
  await recordEvent({ actor: 'user', action: 'data.erased', details: { rows, via: 'cli', files: withFiles, secrets: withSecrets } });
  say(`Deleted ${rows} rows. The next start begins as a new install.`);
  if (withFiles) {
    const dir = dataDirFor(process.platform, process.env, os.homedir());
    for (const sub of ['backups', 'snapshots', 'exports']) {
      const target = path.join(dir, sub);
      if (!fs.existsSync(target)) continue;
      fs.rmSync(target, { recursive: true, force: true });
      say(`Deleted ${target}`);
    }
  }
  if (withSecrets) {
    // The backup key goes too: a backup made before can then be opened only with its recovery code.
    for (const account of [...Object.values(SECRET_ACCOUNTS), BACKUP_KEY_ACCOUNT]) await secretStore().set(account, undefined);
    say('Removed the API keys, alert channel secrets and the backup key from the secret store.');
  } else {
    say('Keys in the secret store are still there; --secrets removes them.');
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--export')) return exportAll(argAfter('--out'));
  if (process.argv.includes('--erase')) {
    if (!confirmsErase(argAfter('--erase'))) fail(`This deletes every row in the database. Run again with --erase ${ERASE_WORD} to go ahead.`);
    return erase(process.argv.includes('--files'), process.argv.includes('--secrets'));
  }
  fail('Use --export [--out <file>] or --erase DELETE [--files] [--secrets].');
}

main()
  .catch((err) => fail((err as Error).message))
  .finally(() => prisma.$disconnect());
