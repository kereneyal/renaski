/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'hono/jsx';
import { DataPage, RecoveryCodePage, RestorePage, type RestoreView } from './data';
import { TodayPage } from './today';
import { newBackupKey, recoveryCode } from '../../backup/format';

(globalThis as unknown as { React: typeof React }).React = React;

const retention = { activityDays: null, dismissedDays: 30 };
const noRestore = { pending: null, result: null, damaged: false };
const local = (entries: unknown[], restore = noRestore) => ({ local: true as const, entries: entries as never[], folder: '/data/backups', restore });
const entry = {
  id: 'snapshots/2026-12-27.jcbk',
  kind: 'daily' as const,
  createdAt: new Date('2026-12-27T08:00:00Z'),
  size: 1000,
  rows: 42,
  tables: 2,
  schema: '20261225220000_auto_scoring',
  sameSchema: true,
  key: 'this-computer' as const,
  problem: null,
};

test('the data page lists the backups and offers the code behind a POST, never a link', async () => {
  const html = (await DataPage({ retention, events: 0, backups: local([entry]) })).toString();
  assert.match(html, /Encrypted backups/);
  assert.match(html, /42 rows/);
  assert.match(html, /action="\/settings\/data\/backup"/);
  assert.match(html, /action="\/settings\/data\/backup\/code"[^>]*>\s*<input type="hidden" name="step" value="confirm"/);
  assert.doesNotMatch(html, /href="[^"]*backup\/code/);
  assert.doesNotMatch(html, /npm run backup\./, 'the old hint that an installed app cannot follow is gone');
});

test('no backup yet: no code button, and a server install is told where its backups are made', async () => {
  const none = (await DataPage({ retention, events: 0, backups: local([]) })).toString();
  assert.doesNotMatch(none, /Show the recovery code/);
  const server = (await DataPage({ retention, events: 0, backups: { local: false } })).toString();
  assert.match(server, /npm run backup on the machine that runs Renaski/);
  assert.doesNotMatch(server, /action="\/settings\/data\/backup"/);
});

test('the first press warns and asks again; only the second shows the code', async () => {
  const code = recoveryCode(newBackupKey());
  const confirm = (await RecoveryCodePage({ step: 'confirm' })).toString();
  assert.match(confirm, /can read everything in them/);
  assert.match(confirm, /password manager/);
  assert.match(confirm, /name="step" value="show"/);
  assert.doesNotMatch(confirm, /jcbk-/);
  const shown = (await RecoveryCodePage({ step: 'show', code })).toString();
  assert.ok(shown.includes(code));
  assert.match(shown, /can read everything in them/);
  assert.match(shown, /data-copy-target="recovery-code"/);
  assert.match(shown, /id="recovery-code"/);
  assert.match(shown, /action="\/settings\/data\/backup\/reminder\/done"/);
  assert.match(shown, /show it again at any time/);
});

test('the route never puts the code in a GET, a redirect, a flash or the activity log', () => {
  const route = readFileSync(join(__dirname, '..', 'routes', 'data.tsx'), 'utf8');
  assert.doesNotMatch(route, /dataRoute\.get\([^)]*backup\/code/);
  const handler = route.slice(route.indexOf("dataRoute.post('/settings/data/backup/code'"), route.indexOf("dataRoute.get('/settings/data/restore'"));
  assert.ok(handler.length > 0);
  assert.match(handler, /SECRET_HEADERS/);
  assert.doesNotMatch(handler, /flashRedirect\([^)]*recoveryCode/);
  assert.doesNotMatch(handler, /logger|console\./);
  assert.match(handler, /action: 'backup\.code\.shown', details: \{ via: 'dashboard' \}/);
  assert.match(route, /'Cache-Control': 'no-store'/);
});

test('Today reminds about the code with two buttons of the person, and nothing when it is not due', async () => {
  const base: Parameters<typeof TodayPage>[0] = {
    attention: { overdue: [], dueToday: [], ready: [], stalled: [], upcoming: [] },
    today: '2026-12-28',
    trackingOn: false,
    recommendation: { kind: 'clear', href: '/jobs', subject: null, detail: null, count: 0 },
    approvals: 0,
    rounds: [],
    waiting: { packs: [], ready: [], matches: [] },
    packsTotal: 0,
    weekly: { rangeStart: '2026-12-22', today: '2026-12-28', actions: [], empty: true, stats: [] },
    speakApp: { pending: 0, refreshedAt: null, failed: false },
    fetchingEnabled: true,
    greeting: 'Good evening',
    flash: null,
  };
  const off = (await TodayPage(base)).toString();
  assert.doesNotMatch(off, /Keep your recovery code/);
  const on = (await TodayPage({ ...base, backupReminder: true })).toString();
  assert.match(on, /Keep your recovery code/);
  assert.match(on, /action="\/settings\/data\/backup\/code"/);
  assert.match(on, /action="\/settings\/data\/backup\/reminder\/done"/);
  assert.doesNotMatch(on, /jcbk-/);
});

test("Today's route counts backups by name only: it never reaches the key, the database dump or a file's bytes", () => {
  const route = readFileSync(join(__dirname, '..', 'routes', 'today.tsx'), 'utf8');
  assert.match(route, /from '..\/..\/backup\/count'/);
  assert.doesNotMatch(route, /backup\/(files|key|database|format)'/);
  const count = readFileSync(join(__dirname, '..', '..', 'backup', 'count.ts'), 'utf8');
  assert.doesNotMatch(count, /from '\.\/(files|key|database|format)'|secrets|openSync|readFileSync/);
});

const route = { kind: 'forward' as const, point: '20261203150000_assisted_apply_foundation', base: [], forward: ['a', 'b'], evidence: 'released' as const, releases: ['2.63.12'] };
const view = (over: Partial<RestoreView> = {}): RestoreView => ({ id: entry.id, entry, route, tooLarge: false, liveBytes: 2_700_000, freeBytes: 50_000_000_000, pending: false, ...over });

test('each backup offers a restore while none is waiting, and says where a file from another computer goes', async () => {
  const html = (await DataPage({ retention, events: 0, backups: local([entry]) })).toString();
  assert.match(html, /href="\/settings\/data\/restore\?backup=snapshots%2F2026-12-27\.jcbk"/);
  assert.match(html, /\/data\/backups/);
  assert.match(html, /version 2\.64 or earlier opens only with its recovery code/);
  const pending = { v: 1 as const, kind: 'restore' as const, incoming: 'renaski_restore_ab12cd34', outgoingAs: 'renaski_previous_20261228210000', finalMigration: 'x', stagedAt: '', backup: { createdAt: '2026-12-27T08:00:00Z', point: 'x', rows: 3, evidence: 'released' as const } };
  const waiting = (await DataPage({ retention, events: 0, backups: local([entry], { ...noRestore, pending }) })).toString();
  assert.doesNotMatch(waiting, /settings\/data\/restore\?backup=/, 'no second restore while one waits');
  assert.match(waiting, /Quit Renaski and open it again to finish it/);
  assert.match(waiting, /action="\/settings\/data\/restore\/cancel"/);
  const result = { v: 1 as const, kind: 'restore' as const, keptAs: 'renaski_previous_20261228210000', swappedAt: '', safetyCopy: null, backup: pending.backup };
  const done = (await DataPage({ retention, events: 0, backups: local([entry], { ...noRestore, result }) })).toString();
  assert.match(done, /action="\/settings\/data\/restore\/keep"/);
  assert.match(done, /action="\/settings\/data\/restore\/undo"/);
  assert.match(done, /deletes, for good, the data that was here before/);
});

test('the restore page says what it replaces, how and the measured space, and asks for the code only when needed', async () => {
  const html = (await RestorePage({ view: view() })).toString();
  assert.match(html, /replaces all the data in Renaski/);
  assert.match(html, /an earlier version/);
  assert.match(html, /2 updates/);
  assert.match(html, /record of version 2\.63\.12/);
  assert.match(html, /50,000 MB free/);
  assert.match(html, /name="code" type="password"/);
  assert.doesNotMatch(html, /name="code"[^>]*required/, 'this computer has the key');
  assert.match(html, /name="confirm" value="yes" required/);
  const other = (await RestorePage({ view: view({ entry: { ...entry, key: 'another-key' } }) })).toString();
  assert.match(other, /name="code"[^>]*required/);
  assert.match(other, /made with another key/);
  const unknown = (await RestorePage({ view: view({ freeBytes: null }) })).toString();
  assert.match(unknown, /could not read the free space/);
});

test('a refused backup gets a reason and a way forward, and no form', async () => {
  const newer = (await RestorePage({ view: view({ route: { code: 'newer', point: 'z', newest: 'y' } }) })).toString();
  assert.match(newer, /cannot restore this backup/);
  assert.match(newer, /newer version of Renaski. Install that version/);
  assert.doesNotMatch(newer, /action="\/settings\/data\/restore"/);
  const damaged = (await RestorePage({ view: view({ route: null }) })).toString();
  assert.match(damaged, /damaged or incomplete/);
});

test('a failed restore says why and never puts the typed code back in the page', async () => {
  const code = recoveryCode(newBackupKey());
  for (const failure of [{ code: 'key' as const, message: code }, { code: 'codeFormat' as const }, { code: 'disk' as const, freeBytes: 1_000_000, needBytes: 9_000_000, step: 'rows' as const }]) {
    const html = (await RestorePage({ view: view(), failure })).toString();
    assert.ok(!html.includes(code), failure.code);
    assert.doesNotMatch(html, /name="code"[^>]*value=/);
  }
  assert.match((await RestorePage({ view: view(), failure: { code: 'disk', freeBytes: 1_000_000, needBytes: 9_000_000, step: 'rows' } })).toString(), /about 9 MB needed, 1 MB free/);
});

test('the restore route reads the code from a POST only, and logs neither the code nor the key', () => {
  const src = readFileSync(join(__dirname, '..', 'routes', 'data.tsx'), 'utf8');
  const get = src.slice(src.indexOf("dataRoute.get('/settings/data/restore'"), src.indexOf("dataRoute.post('/settings/data/restore'"));
  assert.ok(get.length > 0);
  assert.doesNotMatch(get, /form\.code|keyFromRecoveryCode|existingBackupKey/);
  const post = src.slice(src.indexOf("dataRoute.post('/settings/data/restore'"), src.indexOf("dataRoute.post('/settings/data/restore/cancel'"));
  assert.match(post, /keyFromRecoveryCode\(typed\)/);
  for (const line of post.split('\n').filter((l) => /logger\.|recordEvent\(/.test(l))) assert.doesNotMatch(line, /typed|key\b|form\.code/, line);
});

test('a backup file can be chosen in the page, and a chosen one can be removed again from its restore page', async () => {
  const html = (await DataPage({ retention, events: 0, backups: local([entry]) })).toString();
  assert.match(html, /action="\/settings\/data\/restore\/file" enctype="multipart\/form-data"/);
  assert.match(html, /name="file" type="file" accept="\.jcbk"/);
  const chosen = { ...entry, id: 'backups/chosen-2026-12-28T22-00-00-000Z.jcbk', kind: 'chosen' as const, key: 'another-key' as const };
  const page = (await RestorePage({ view: view({ id: chosen.id, entry: chosen }) })).toString();
  assert.match(page, /Chosen from a file/);
  assert.match(page, /action="\/settings\/data\/restore\/discard"/);
  assert.match(page, /name="code"[^>]*required/);
  const listed = (await RestorePage({ view: view() })).toString();
  assert.doesNotMatch(listed, /restore\/discard/, 'a backup the app made is never removed from here');
});

test('a backup larger than the page restores says so, offers no form, and the upload takes the same limit', async () => {
  const big = (await RestorePage({ view: view({ tooLarge: true }) })).toString();
  assert.match(big, /larger than the page can restore safely: more than 64 MB as a file, or rows that unpack to more than 256 MB/);
  assert.doesNotMatch(big, /action="\/settings\/data\/restore"/);
  assert.match((await RestorePage({ view: view(), failure: { code: 'too-large', limitBytes: 256 * 1024 * 1024 } })).toString(), /more than 64 MB as a file, or rows that unpack to more than 256 MB/);
  assert.match((await DataPage({ retention, events: 0, backups: local([entry]) })).toString(), /up to 64 MB/);
  const src = readFileSync(join(__dirname, '..', 'routes', 'data.tsx'), 'utf8');
  const upload = src.slice(src.indexOf("'/settings/data/restore/file'"), src.indexOf("dataRoute.post('/settings/data/restore/discard'"));
  assert.match(upload, /maxSize: MAX_RESTORE_FILE_BYTES \+ BODY_SLACK_BYTES/);
  assert.match(upload, /file\.size > MAX_RESTORE_FILE_BYTES/);
});
