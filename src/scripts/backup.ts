import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../db';
import { dataDirFor } from '../local/data-dir';
import { dumpDatabase, restoreDatabase } from '../backup/database';
import { backupKey, existingBackupKey } from '../backup/key';
import { openBackup, readHeader, recoveryCode, sealBackup } from '../backup/format';
import { swapPending } from '../backup/restore-swap';
import { config } from '../config';

/*
 * Encrypted backup and restore (ADR 1005):
 *
 *   npm run backup                         every row, encrypted, into <data folder>/backups/
 *   npm run backup -- --out <file>         …into that file instead
 *   npm run backup -- --show-key           the recovery code: write it down, it opens the files anywhere
 *   npm run backup -- --verify <file>      decrypts and checks a file; changes nothing
 *   npm run backup -- --restore <file> --yes
 *                                          replaces every row with the file's, after a safety backup
 *
 * Restore with only the database up (`npm run db`): a worker ticking beside it
 * would write into the tables while they are replaced. On another machine,
 * set APPLYPACK_BACKUP_KEY to the recovery code.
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

function backupsDir(): string {
  return path.join(dataDirFor(process.platform, process.env, os.homedir()), 'backups');
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

function writePrivate(file: string, bytes: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, bytes, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function create(out: string | undefined, label = 'backup'): Promise<string> {
  const { key, created } = await backupKey();
  const now = new Date();
  const dump = await dumpDatabase(prisma);
  const file = out ?? path.join(backupsDir(), `${label}-${stamp(now)}.jcbk`);
  writePrivate(file, sealBackup(dump.tables, { schema: dump.schema, migrations: dump.migrations, createdAt: now }, key));
  const rows = dump.tables.reduce((n, t) => n + t.rows.length, 0);
  say(`Backup written: ${file}`);
  say(`  ${dump.tables.length} tables, ${rows} rows, schema ${dump.schema}`);
  if (created) {
    say();
    say('A new backup key was made and stored in the secret store. Its recovery code opens');
    say('these files on any machine; see it with: npm run backup -- --show-key');
  }
  return file;
}

async function load(file: string) {
  if (!fs.existsSync(file)) fail(`No such file: ${file}`);
  const bytes = fs.readFileSync(file);
  readHeader(bytes); // a file that is not a backup is said before any key is asked for
  const key = await existingBackupKey();
  if (!key) fail('No backup key on this machine. Set APPLYPACK_BACKUP_KEY to the recovery code of the machine that made the file.');
  return openBackup(bytes, key);
}

/**
 * `--finish-restore [--safety <file>]`: the launcher's step at a start when a
 * restore staged on the page is waiting (ADR 1082). Run after the copy of the
 * live data and before the worker or the dashboard. Exit 0 when there was
 * nothing to do or the switch is done, 2 when the waiting restore was set
 * aside, 1 when it failed and still waits. Prints no row, key or code.
 */
async function finishRestore(): Promise<void> {
  const safety = argAfter('--safety') ?? null;
  const outcome = await swapPending({ databaseUrl: config.DATABASE_URL, dataDir: dataDirFor(process.platform, process.env, os.homedir()), safetyCopy: safety });
  if (outcome.kind === 'none') return;
  if (outcome.kind === 'swapped' || outcome.kind === 'finished') {
    say(
      outcome.pending.kind === 'undo'
        ? 'The restore is undone: your earlier data is back. The restored data is kept until you delete it on Settings, Your data.'
        : `The restore is done: the backup from ${outcome.pending.backup.createdAt} is now your data. What was there before is kept until you choose on Settings, Your data.`,
    );
    return;
  }
  if (outcome.kind === 'busy') {
    process.stderr.write(`The restore is still waiting: ${outcome.sessions} other connection(s) to the database were open. Nothing was changed.\n`);
    process.exitCode = 1;
    return;
  }
  process.stderr.write(`The waiting restore was set aside (${outcome.why}). Your data was not changed.\n`);
  process.exitCode = 2;
}

async function main(): Promise<void> {
  if (process.argv.includes('--finish-restore')) return finishRestore();
  if (process.argv.includes('--show-key')) {
    const { key, created } = await backupKey();
    say(recoveryCode(key));
    if (created) say('(made just now: no backup used it yet)');
    return;
  }
  const verify = argAfter('--verify');
  if (verify) {
    const { header } = await load(verify);
    say(`OK: ${verify} decrypts and every table matches its fingerprint.`);
    say(`  made ${header.createdAt}, schema ${header.schema}, ${header.tables.reduce((n, t) => n + t.rows, 0)} rows`);
    return;
  }
  const restore = argAfter('--restore');
  if (restore) {
    const backup = await load(restore);
    if (!process.argv.includes('--yes')) {
      fail(`This replaces every row in the database with the backup from ${backup.header.createdAt}. Run again with --yes to go ahead.`);
    }
    // Whatever is there now is kept first, so the restore itself can be undone.
    const safety = await create(undefined, 'pre-restore');
    const result = await restoreDatabase(prisma, { schema: backup.header.schema, tables: backup.tables, summary: backup.header.tables });
    say(`Restored ${result.reduce((n, t) => n + t.rows, 0)} rows into ${result.length} tables; every table matches the backup.`);
    say(`What was there before is in ${safety}.`);
    return;
  }
  await create(argAfter('--out'));
}

main()
  .catch((err) => fail((err as Error).message))
  .finally(() => prisma.$disconnect());
