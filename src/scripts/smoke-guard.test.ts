import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertDisposableDatabase, disposableDatabaseVerdict } from './smoke-guard';

const LOCAL = 'postgresql://applypack:pw@127.0.0.1:55432/scratch';
const flag = '1';

describe('disposableDatabaseVerdict', () => {
  it('accepts a named throwaway database on this machine, with the flag, when not the built-in one', () => {
    assert.deepEqual(disposableDatabaseVerdict({ installPorts: [], explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: flag }), { ok: true, database: 'scratch' });
  });

  it('refuses when the built-in database of a local install is in use, even with every other check passing', () => {
    const v = disposableDatabaseVerdict({ installPorts: [], explicitUrl: LOCAL, usesBuiltIn: true, disposableFlag: flag });
    assert.equal(v.ok, false);
  });

  it('refuses an unset DATABASE_URL, which is how the fallback to the live database happens', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: undefined, usesBuiltIn: false, disposableFlag: flag }).ok, false);
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: '   ', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses without the explicit disposable flag', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: undefined }).ok, false);
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: 'true' }).ok, false);
  });

  it('refuses a database that is not named as disposable, such as the app\'s own name', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: 'postgresql://applypack:pw@127.0.0.1:5434/applypack', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses a remote host even when the name looks disposable', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: 'postgresql://u:p@db.example.com:5432/scratch', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses an unparseable URL', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: 'not a url', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });
});

describe('the database server of an install is refused whatever the database is called (incident 2026-12-20)', () => {
  it('refuses a scratch database on the built-in database\'s port', () => {
    for (const url of ['postgresql://u:p@127.0.0.1:5434/scratch', 'postgresql://u:p@localhost:5434/test_x', 'postgresql://u:p@[::1]:5434/smoke'])
      assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: url, usesBuiltIn: false, disposableFlag: flag }).ok, false, url);
  });

  it('refuses the port another install\'s db.json names', () => {
    const v = disposableDatabaseVerdict({ installPorts: [5435], explicitUrl: 'postgresql://u:p@127.0.0.1:5435/scratch', usesBuiltIn: false, disposableFlag: flag });
    assert.equal(v.ok, false);
    assert.match(v.ok ? '' : v.reason, /server of a Renaski install/);
  });

  it('reads an address with no port as 5432, and keeps accepting a throwaway server of its own', () => {
    assert.equal(disposableDatabaseVerdict({ installPorts: [5432], explicitUrl: 'postgresql://u:p@localhost/smoke', usesBuiltIn: false, disposableFlag: flag }).ok, false);
    assert.equal(disposableDatabaseVerdict({ installPorts: [5434], explicitUrl: 'postgresql://u:p@localhost:5432/smoke', usesBuiltIn: false, disposableFlag: flag }).ok, true);
  });
});

describe('assertDisposableDatabase', () => {
  it('throws before anything is written when the target is not disposable', () => {
    assert.throws(() => assertDisposableDatabase({ installPorts: [], explicitUrl: undefined, usesBuiltIn: true, disposableFlag: undefined }), /refusing to write/);
  });
});

describe('the smoke script stops before its first write', () => {
  it('calls the guard as the first statement of main()', () => {
    const text = readFileSync(join(__dirname, 'route-smoke.ts'), 'utf8');
    const body = text.slice(text.indexOf('async function main(): Promise<void> {'));
    const firstStatement = body.split('\n').slice(1).find((line) => line.trim() !== '' && !line.trim().startsWith('//')) ?? '';
    assert.match(firstStatement, /assertDisposableDatabase\(/);
  });
});

it('the built-in database is accepted only for an isolated run that passes every check', () => {
  const isolated = { runRoot: '/tmp/r', temporaryRoots: ['/tmp'], dataDir: '/tmp/r/data', home: '/tmp/r/home', tmpDir: '/tmp/r/tmp', realHome: '/Users/owner', secretStore: 'file', explicitDatabaseUrl: false, credentialVariables: [] };
  assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1', isolated }).ok, true);
  const refusedCase = disposableDatabaseVerdict({ installPorts: [], explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1', isolated: { ...isolated, dataDir: '/Users/owner/Library/Application Support/Renaski' } });
  assert.equal(refusedCase.ok, false);
  if (!refusedCase.ok) assert.match(refusedCase.reason, /built-in database is refused/);
  assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1' }).ok, false);
  assert.equal(disposableDatabaseVerdict({ installPorts: [], explicitUrl: undefined, usesBuiltIn: true, disposableFlag: undefined, isolated }).ok, false);
});
