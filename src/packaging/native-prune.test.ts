import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPECTED_PRUNED_LIBS, PruneError, controlModule, planPrune, unexpectedPrune, whyUnloadable } from './native-prune';

const inBundle = (n: string): boolean => ['libssl.3.dylib', 'libxml2.2.dylib'].includes(n);

test('prune: a module that needs a library the bundle lacks, or one outside it, cannot load', () => {
  assert.deepEqual(whyUnloadable({ name: 'a.dylib', dependencies: ['/usr/lib/libSystem.B.dylib', '@rpath/libssl.3.dylib'] }, inBundle), []);
  assert.match(whyUnloadable({ name: 'a.dylib', dependencies: ['@rpath/libxslt.1.dylib'] }, inBundle).join('|'), /libxslt.*not in the bundle/);
  assert.match(whyUnloadable({ name: 'a.dylib', dependencies: ['/Library/edb/languagepack/v4/Perl-5.38/lib/CORE/libperl.dylib'] }, inBundle).join('|'), /outside the bundle/);
  assert.match(whyUnloadable({ name: 'a.dylib', dependencies: ['/opt/homebrew/lib/libx.dylib'] }, inBundle).join('|'), /outside/);
});

test('prune: a control file names its module', () => {
  assert.equal(controlModule("comment = 'x'\nmodule_pathname = '$libdir/plperl'\n"), 'plperl');
  assert.equal(controlModule("comment = 'x'\n"), null);
  assert.equal(controlModule("module_pathname = '$libdir/'"), null);
});

const libs = [
  { name: 'plperl.dylib', dependencies: ['/Library/edb/languagepack/v4/Perl-5.38/lib/CORE/libperl.dylib'] },
  { name: 'hstore.dylib', dependencies: ['/usr/lib/libSystem.B.dylib'] },
];
const controls = [
  { name: 'plperl.control', text: "module_pathname = '$libdir/plperl'" },
  { name: 'plperlu.control', text: "module_pathname = '$libdir/plperl'" },
  { name: 'hstore.control', text: "module_pathname = '$libdir/hstore'" },
  { name: 'plpgsql.control', text: "module_pathname = '$libdir/plpgsql'" },
];
const extensionFiles = ['plperl.control', 'plperl--1.0.sql', 'plperlu.control', 'plperlu--1.0.sql', 'hstore.control', 'hstore--1.8.sql', 'plpgsql.control'];

test('prune: the module, the extensions that load it and their scripts go; nothing else', () => {
  const plan = planPrune({ libs, inBundle, controls, extensionFiles, keptNeeds: new Set() });
  assert.deepEqual(plan.libs.map((l) => l.name), ['plperl.dylib']);
  assert.deepEqual(plan.extensionFiles, ['plperl--1.0.sql', 'plperl.control', 'plperlu--1.0.sql', 'plperlu.control']);
});

test('prune: a module a kept file asks for stops the build', () => {
  assert.throws(() => planPrune({ libs, inBundle, controls, extensionFiles, keptNeeds: new Set(['plperl.dylib']) }), PruneError);
});

test('prune: the expected list is held against the derived one', () => {
  const plan = planPrune({ libs, inBundle, controls, extensionFiles, keptNeeds: new Set() });
  const diff = unexpectedPrune(plan);
  assert.deepEqual(diff.extra, []);
  assert.equal(diff.missing.length, EXPECTED_PRUNED_LIBS.length - 1);
  assert.deepEqual(unexpectedPrune({ libs: [{ name: 'newer.dylib', why: ['x'] }], extensionFiles: [] }).extra, ['newer.dylib']);
});
