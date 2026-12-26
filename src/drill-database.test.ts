import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DRILL_DATABASE_ENV, drillDatabaseVerdict, drillTarget, type DrillDatabaseInput } from './drill-database';
import { installDataDirs } from './local/desktop-mode';

const HOME = '/Users/someone';
const TMP = '/private/var/folders/xy/T';
const LIVE = `${HOME}/Library/Application Support/Renaski`;
const DESKTOP = `${HOME}/Library/Application Support/Renaski Desktop`;
const DESKTOP_DEV = `${HOME}/Library/Application Support/Renaski Desktop Dev`;
const SECRET = 'pw-0123456789abcdef-SECRET';
const scratch = `${TMP}/drill-data`;

function input(env: NodeJS.ProcessEnv, over: Partial<DrillDatabaseInput> = {}): DrillDatabaseInput {
  const ports: Record<string, number> = { [LIVE]: 5434, [DESKTOP]: 5440, [DESKTOP_DEV]: 5441, [scratch]: 63120 };
  return {
    env,
    installs: [
      { dir: LIVE, port: 5434 },
      { dir: DESKTOP, port: 5440 },
      { dir: DESKTOP_DEV, port: 5441 },
    ],
    tempRoots: [TMP, '/private/tmp'],
    realpath: (d) => d,
    portOf: (d) => ports[d] ?? null,
    ...over,
  };
}
const url = (port: number, db = 'postgres', host = '127.0.0.1') => `postgresql://applypack:${SECRET}@${host}:${port}/${db}`;
const problems = (v: ReturnType<typeof drillDatabaseVerdict>) => (v.ok ? [] : v.problems);

describe('drillDatabaseVerdict (ADR 1070)', () => {
  it('a temporary data folder whose own db.json names the port is allowed', () => {
    assert.deepEqual(drillDatabaseVerdict(input({ DATABASE_URL: url(63120), APPLYPACK_DATA_DIR: scratch })), { ok: true, kind: 'temporary', target: '127.0.0.1:63120/postgres' });
  });

  it('a worktree with no .env: no DATABASE_URL is refused, never filled from db.json', () => {
    const v = drillDatabaseVerdict(input({ APPLYPACK_DATA_DIR: scratch }));
    assert.equal(v.ok, false);
    assert.match(problems(v).join('\n'), /DATABASE_URL was not given/);
  });

  it('no data folder given is refused, even with a temporary URL', () => {
    assert.match(problems(drillDatabaseVerdict(input({ DATABASE_URL: url(63120) }))).join('\n'), /APPLYPACK_DATA_DIR was not given/);
  });

  it("the live install's db.json port is refused, even with the exact opt-in", () => {
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(5434), APPLYPACK_DATA_DIR: scratch, [DRILL_DATABASE_ENV]: '127.0.0.1:5434/postgres' }));
    assert.equal(v.ok, false);
    assert.match(problems(v).join('\n'), /port 5434 .*Renaski/);
  });

  it("a desktop profile's port is refused, by localhost and ::1 too", () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      for (const port of [5440, 5441]) {
        const v = drillDatabaseVerdict(input({ DATABASE_URL: url(port, 'postgres', host), APPLYPACK_DATA_DIR: scratch, [DRILL_DATABASE_ENV]: `${host}:${port}/postgres` }));
        assert.equal(v.ok, false, `${host}:${port}`);
      }
    }
  });

  it('the built-in database port is refused even when no install wrote a db.json', () => {
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(5434), APPLYPACK_DATA_DIR: scratch }, { installs: [{ dir: LIVE, port: null }] }));
    assert.match(problems(v).join('\n'), /port 5434/);
  });

  it("a live data folder is refused — itself, inside it, or around it", () => {
    for (const dir of [LIVE, `${LIVE}/sub`, `${HOME}/Library/Application Support`, DESKTOP, DESKTOP_DEV]) {
      const v = drillDatabaseVerdict(input({ DATABASE_URL: url(63120), APPLYPACK_DATA_DIR: dir, [DRILL_DATABASE_ENV]: '127.0.0.1:63120/postgres' }));
      assert.equal(v.ok, false, dir);
      assert.match(problems(v).join('\n'), /install's own data folder/);
    }
  });

  it('a link to the live folder is judged by its real path', () => {
    const link = `${TMP}/looks-temporary`;
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(63120), APPLYPACK_DATA_DIR: link }, { realpath: (d) => (d === link ? LIVE : d) }));
    assert.equal(v.ok, false);
  });

  it('a temporary folder whose db.json names another port is not temporary for this URL', () => {
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(55555), APPLYPACK_DATA_DIR: scratch }));
    assert.match(problems(v).join('\n'), /not a temporary database.*RENASKI_DRILL_DATABASE=127\.0\.0\.1:55555\/postgres/);
  });

  it('a folder outside the temporary folder needs the opt-in, and the opt-in names one database exactly', () => {
    const env = { DATABASE_URL: url(5432, 'ci', 'localhost'), APPLYPACK_DATA_DIR: '/home/runner/work/_temp/drill-data' };
    assert.equal(drillDatabaseVerdict(input(env)).ok, false);
    assert.equal(drillDatabaseVerdict(input({ ...env, [DRILL_DATABASE_ENV]: '1' })).ok, false);
    assert.equal(drillDatabaseVerdict(input({ ...env, [DRILL_DATABASE_ENV]: 'localhost:5432/other' })).ok, false);
    assert.equal(drillDatabaseVerdict(input({ ...env, [DRILL_DATABASE_ENV]: 'localhost:5432' })).ok, false);
    assert.deepEqual(drillDatabaseVerdict(input({ ...env, [DRILL_DATABASE_ENV]: 'localhost:5432/ci' })), { ok: true, kind: 'opted-in', target: 'localhost:5432/ci' });
  });

  it('a remote host is never temporary, whatever its folder', () => {
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(63120, 'postgres', 'db.example.com'), APPLYPACK_DATA_DIR: scratch }));
    assert.equal(v.ok, false);
  });

  it('the database name alone decides nothing: a "throwaway" name on a live port is refused', () => {
    const v = drillDatabaseVerdict(input({ DATABASE_URL: url(5434, 'throwaway_drill'), APPLYPACK_DATA_DIR: scratch }));
    assert.equal(v.ok, false);
  });

  it('a relative data folder and a URL that is not postgres are refused', () => {
    assert.equal(drillDatabaseVerdict(input({ DATABASE_URL: url(63120), APPLYPACK_DATA_DIR: 'drill-data' })).ok, false);
    assert.equal(drillDatabaseVerdict(input({ DATABASE_URL: 'mysql://x@127.0.0.1:3306/a', APPLYPACK_DATA_DIR: scratch })).ok, false);
  });

  it('no problem ever carries the password or the user', () => {
    const cases: NodeJS.ProcessEnv[] = [
      { DATABASE_URL: url(5434), APPLYPACK_DATA_DIR: LIVE },
      { DATABASE_URL: url(55555), APPLYPACK_DATA_DIR: scratch },
      { DATABASE_URL: url(5432, 'ci', 'localhost'), APPLYPACK_DATA_DIR: '/x', [DRILL_DATABASE_ENV]: 'localhost:5432/no' },
    ];
    for (const env of cases) {
      const text = JSON.stringify(drillDatabaseVerdict(input(env)));
      assert.equal(text.includes(SECRET), false);
      assert.equal(text.includes('applypack:'), false);
    }
  });

  it('drillTarget reads host, port (5432 by default) and name, and drops the query', () => {
    assert.equal(drillTarget('postgresql://u:p@LocalHost/ci?schema=drill_x')?.text, 'localhost:5432/ci');
    assert.equal(drillTarget('postgresql://u:p@127.0.0.1:63120/postgres')?.text, '127.0.0.1:63120/postgres');
    assert.equal(drillTarget('not a url'), null);
  });

  it('installDataDirs names the legacy folder and both desktop profiles, ignoring APPLYPACK_DATA_DIR', () => {
    assert.deepEqual(installDataDirs('darwin', { APPLYPACK_DATA_DIR: '/elsewhere' }, HOME), [LIVE, DESKTOP, DESKTOP_DEV]);
  });
});

describe('every drill that opens the database imports the guard first (ADR 1070)', () => {
  const dir = path.join(__dirname, 'scripts');
  // These start a throwaway cluster of their own and never import config.ts or db.ts.
  const OWN_CLUSTER = new Set(['migration-drill.ts', 'desktop-access-drill.ts', 'sealed-drill.ts', 'unicode-path-drill.ts']);
  const OPENS_DATABASE = /from '\.\.\/(config|db)'|from '@prisma\/client'/;
  const drills = readdirSync(dir).filter((f) => f.endsWith('-drill.ts'));

  it('finds the drills', () => {
    assert.ok(drills.length >= 6);
  });

  for (const file of drills) {
    it(file, () => {
      const text = readFileSync(path.join(dir, file), 'utf8');
      const imports = text.split('\n').filter((l) => /^import /.test(l));
      if (OWN_CLUSTER.has(file)) {
        assert.equal(OPENS_DATABASE.test(text), false, `${file} is listed as starting its own cluster but imports config, db or the Prisma client`);
        return;
      }
      assert.equal(imports[0], "import './drill-guard';", `${file}: the guard must be the first import, before anything that opens the database`);
    });
  }
});
