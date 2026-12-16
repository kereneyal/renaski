import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { identityProblems, type Identity } from '../packaging/identity';
import { IsolationBreach, MockApp, MockSystem, bundleKeyedLocations, legacyTouched } from './identity-migration';

const OLD = 'local.renaski.desktop';
const NEW = 'test.invalid.renaski';
const root = path.resolve(__dirname, '..', '..');
const shipped = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'identity.json'), 'utf8')) as Identity;

function world(): { sys: MockSystem; before: [string, string][] } {
  const sys = new MockSystem();
  sys.seedLegacy();
  return { sys, before: [...sys.files, ...sys.keychain] };
}

test('migration: the new identity opens the data and the secret the old one wrote, because neither depends on the identifier', () => {
  const { sys } = world();
  sys.installed.add(OLD);
  const a = new MockApp(sys, OLD);
  a.start();
  a.writeData('postgres/PG_VERSION', '16');
  a.writeSecret('backup-key', 'synthetic-secret');
  a.stop();
  sys.installed.add(NEW);
  const b = new MockApp(sys, NEW);
  assert.equal(b.dataDir, a.dataDir);
  assert.equal(b.service, a.service);
  assert.notEqual(b.dataDir, sys.legacyDir);
  b.start();
  assert.equal(b.readData('postgres/PG_VERSION'), '16');
  assert.equal(b.readSecret('backup-key'), 'synthetic-secret');
  b.stop();
});

test('migration: both installed at once never run on one folder', () => {
  const { sys } = world();
  sys.installed.add(OLD).add(NEW);
  const a = new MockApp(sys, OLD);
  const b = new MockApp(sys, NEW);
  a.start();
  assert.throws(() => b.start(), IsolationBreach);
  a.stop();
  b.start();
  assert.throws(() => a.start(), /in use by test.invalid.renaski/);
});

test('migration: rolling back and reinstalling keeps the data and the secret', () => {
  const { sys } = world();
  sys.installed.add(OLD).add(NEW);
  const a = new MockApp(sys, OLD);
  const b = new MockApp(sys, NEW);
  b.start();
  b.writeData('state', 'one');
  b.writeSecret('key', 'k');
  b.stop();
  sys.installed.delete(NEW); // roll back: the new app is removed
  a.start();
  assert.equal(a.readData('state'), 'one');
  assert.equal(a.readSecret('key'), 'k');
  a.writeData('state', 'two');
  a.stop();
  sys.installed.add(NEW); // install it again
  b.start();
  assert.equal(b.readData('state'), 'two');
  b.stop();
});

test('migration: nothing in any of it touched the legacy folder or the legacy Keychain service, and they are as they were', () => {
  const { sys, before } = world();
  sys.installed.add(OLD).add(NEW);
  for (const id of [OLD, NEW, OLD]) {
    const app = new MockApp(sys, id);
    app.start();
    app.writeData('x', id);
    app.writeSecret('k', id);
    app.readData('x');
    app.readSecret('k');
    app.stop();
  }
  assert.deepEqual(legacyTouched(sys), []);
  assert.deepEqual([...sys.files].filter(([k]) => k.startsWith(`${sys.legacyDir}/`)), before.filter(([k]) => k.startsWith(`${sys.legacyDir}/`)));
  assert.equal(sys.keychain.get('Renaski/backup-key'), 'legacy secret');
});

test('migration: an app that tries to reach the legacy install is refused by the rehearsal, and the attempt is not logged as an access', () => {
  const { sys } = world();
  sys.installed.add(NEW);
  const app = new MockApp(sys, NEW);
  assert.throws(() => app.readData('../Renaski/legacy.db'), IsolationBreach);
  const legacy = Object.create(app, { dataDir: { value: sys.legacyDir } }) as MockApp;
  assert.throws(() => legacy.readData('legacy.db'), IsolationBreach);
  const keychainLegacy = Object.create(app, { service: { value: sys.legacyService } }) as MockApp;
  assert.throws(() => keychainLegacy.readSecret('backup-key'), IsolationBreach);
  assert.deepEqual(legacyTouched(sys), []);
});

test('migration: the record changes the identifier and nothing else; a change of data folder or Keychain service is refused', () => {
  const permanent: Identity = { ...shipped, status: 'final', appId: 'com.invalid-example.renaski', proposal: { appId: 'com.invalid-example.renaski', domain: 'invalid-example.com', domainOwner: 'An Invented Owner', ownershipDeclaredByOwner: true } };
  assert.deepEqual(identityProblems(permanent, { release: true }), []);
  assert.deepEqual(permanent.preserved, shipped.preserved);
  assert.match(identityProblems({ ...permanent, preserved: { ...permanent.preserved, dataFolders: ['Renaski'] } }).join('|'), /data folders changed/);
  assert.match(identityProblems({ ...permanent, preserved: { ...permanent.preserved, keychainServices: ['Renaski'] } }).join('|'), /Keychain services changed/);
});

test('migration: the shipped record is the approved move from the local-QA identifier, with nothing else changed', () => {
  assert.equal(shipped.status, 'final');
  assert.equal(shipped.appId, 'io.github.kereneyal.renaski');
  assert.notEqual(shipped.appId, OLD);
  assert.deepEqual(identityProblems(shipped, { release: true }), []);
  assert.deepEqual(shipped.preserved, { dataFolders: ['Renaski Desktop', 'Renaski Desktop Dev'], keychainServices: ['Renaski-Desktop', 'Renaski-Desktop-Dev'] });
  // The rehearsal on the real identifiers: the shipped one opens what the local-QA one wrote.
  const { sys } = world();
  sys.installed.add(OLD).add(shipped.appId);
  const a = new MockApp(sys, OLD);
  a.start();
  a.writeData('postgres/PG_VERSION', '16');
  a.writeSecret('backup-key', 'synthetic-secret');
  a.stop();
  const b = new MockApp(sys, shipped.appId);
  assert.equal(b.dataDir, a.dataDir);
  assert.equal(b.service, a.service);
  b.start();
  assert.equal(b.readData('postgres/PG_VERSION'), '16');
  assert.equal(b.readSecret('backup-key'), 'synthetic-secret');
  b.stop();
  assert.deepEqual(legacyTouched(sys), []);
});

test('migration: nothing that matters lives where macOS keys by bundle identifier, for the old identifier or the new', () => {
  const { sys } = world();
  for (const id of [OLD, NEW]) {
    const app = new MockApp(sys, id);
    for (const keyed of bundleKeyedLocations(id, sys.home)) {
      assert.ok(!app.dataDir.startsWith(keyed) && !keyed.startsWith(`${app.dataDir}/`), `${app.dataDir} vs ${keyed}`);
    }
  }
  assert.ok(bundleKeyedLocations(OLD, sys.home).every((p) => !bundleKeyedLocations(NEW, sys.home).includes(p)), 'the two identifiers share none of them');
});

test('migration: a change of signing identity keeps the Keychain items, because the product writes them through /usr/bin/security with no per-app access list', () => {
  // The item's access list trusts the tool that created it, /usr/bin/security (Apple's), not the Renaski binary, so
  // neither a new bundle identifier nor a Developer ID in place of an ad hoc signature changes who may read it. If
  // the store ever moves to a native Keychain API (a per-app access list), this assumption breaks: the migration plan
  // must then add a re-keying step, and this test is where that is noticed.
  const store = fs.readFileSync(path.join(root, 'src', 'secrets', 'store.ts'), 'utf8');
  assert.match(store, /const SECURITY_BIN = '\/usr\/bin\/security';/);
  const writes = store.split('\n').filter((l) => /add-generic-password/.test(l) && !/^\s*(\*|\/\/)/.test(l));
  assert.ok(writes.length > 0);
  for (const w of writes) assert.ok(!/ -T | -A /.test(w), `a write sets an access list: ${w.trim()}`);
  assert.ok(!/keytar|SecItemAdd|SecKeychain|safeStorage/.test(store), 'the store uses no per-app Keychain API');
});
