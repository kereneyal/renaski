import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertDisposableDatabase, disposableDatabaseVerdict } from './smoke-guard';

const LOCAL = 'postgresql://applypack:pw@127.0.0.1:55432/scratch';
const flag = '1';

describe('disposableDatabaseVerdict', () => {
  it('accepts a named throwaway database on this machine, with the flag, when not the built-in one', () => {
    assert.deepEqual(disposableDatabaseVerdict({ explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: flag }), { ok: true, database: 'scratch' });
  });

  it('refuses when the built-in database of a local install is in use, even with every other check passing', () => {
    const v = disposableDatabaseVerdict({ explicitUrl: LOCAL, usesBuiltIn: true, disposableFlag: flag });
    assert.equal(v.ok, false);
  });

  it('refuses an unset DATABASE_URL, which is how the fallback to the live database happens', () => {
    assert.equal(disposableDatabaseVerdict({ explicitUrl: undefined, usesBuiltIn: false, disposableFlag: flag }).ok, false);
    assert.equal(disposableDatabaseVerdict({ explicitUrl: '   ', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses without the explicit disposable flag', () => {
    assert.equal(disposableDatabaseVerdict({ explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: undefined }).ok, false);
    assert.equal(disposableDatabaseVerdict({ explicitUrl: LOCAL, usesBuiltIn: false, disposableFlag: 'true' }).ok, false);
  });

  it('refuses a database that is not named as disposable, such as the app\'s own name', () => {
    assert.equal(disposableDatabaseVerdict({ explicitUrl: 'postgresql://applypack:pw@127.0.0.1:5434/applypack', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses a remote host even when the name looks disposable', () => {
    assert.equal(disposableDatabaseVerdict({ explicitUrl: 'postgresql://u:p@db.example.com:5432/scratch', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });

  it('refuses an unparseable URL', () => {
    assert.equal(disposableDatabaseVerdict({ explicitUrl: 'not a url', usesBuiltIn: false, disposableFlag: flag }).ok, false);
  });
});

describe('assertDisposableDatabase', () => {
  it('throws before anything is written when the target is not disposable', () => {
    assert.throws(() => assertDisposableDatabase({ explicitUrl: undefined, usesBuiltIn: true, disposableFlag: undefined }), /refusing to write/);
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
  assert.equal(disposableDatabaseVerdict({ explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1', isolated }).ok, true);
  const refusedCase = disposableDatabaseVerdict({ explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1', isolated: { ...isolated, dataDir: '/Users/owner/Library/Application Support/Renaski' } });
  assert.equal(refusedCase.ok, false);
  if (!refusedCase.ok) assert.match(refusedCase.reason, /built-in database is refused/);
  assert.equal(disposableDatabaseVerdict({ explicitUrl: undefined, usesBuiltIn: true, disposableFlag: '1' }).ok, false);
  assert.equal(disposableDatabaseVerdict({ explicitUrl: undefined, usesBuiltIn: true, disposableFlag: undefined, isolated }).ok, false);
});
