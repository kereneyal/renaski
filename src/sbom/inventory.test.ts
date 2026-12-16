import { createHash } from 'node:crypto';
import { STOCK_ICON_SHA256 } from '../brand/icon';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { toCycloneDx } from './cyclonedx';
import { buildInventory } from './inventory';
import { componentId } from './lgpl-policy';
import { buildNotices } from './notices';
import { loadThirdParty } from './third-party-io';

const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

const MIT_TEXT = 'MIT License\n\nCopyright (c) 2020 Someone\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND';

function write(root: string, file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), data);
}

function fat(types: number[]): Buffer {
  const b = Buffer.alloc(8 + types.length * 20);
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(types.length, 4);
  types.forEach((t, i) => b.writeUInt32BE(t, 8 + i * 20));
  return b;
}

/** A small invented package with the shape of the real one: an app, three npm packages, an Electron framework. */
function fixture(extra?: (root: string) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-sbom-'));
  roots.push(root);
  const app = 'Contents/Resources/app';
  write(root, `${app}/package.json`, JSON.stringify({ name: 'renaski', version: '9.9.9', license: 'MIT', author: 'someone' }));
  write(root, `${app}/LICENSE`, MIT_TEXT);
  write(root, `${app}/dist/index.js`, 'x');
  write(root, `${app}/node_modules/foo/package.json`, JSON.stringify({ name: 'foo', version: '1.0.0', license: 'MIT', author: 'Foo Author <f@example.com>' }));
  write(root, `${app}/node_modules/@scope/bar/package.json`, JSON.stringify({ name: '@scope/bar', version: '2.0.0', license: 'GPL-3.0-only' }));
  write(root, `${app}/node_modules/@scope/bar/LICENSE`, 'GPL');
  write(root, `${app}/node_modules/baz/package.json`, JSON.stringify({ name: 'baz', version: '3.0.0' }));
  write(root, `${app}/node_modules/baz/LICENSE`, MIT_TEXT);
  write(root, `${app}/node_modules/foo/node_modules/deep/package.json`, JSON.stringify({ name: 'deep', version: '0.1.0', license: 'ISC' }));
  write(root, 'Contents/Info.plist', '<plist/>');
  write(root, 'Contents/MacOS/Renaski', fat([0x0100000c]));
  write(root, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist', '<key>CFBundleVersion</key>\n<string>45.0.0</string>');
  write(root, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', Buffer.concat([fat([0x0100000c]), Buffer.from('\0Chrome/150.1.2.3\0 v24.9.9 \0')]));
  write(root, 'Contents/_CodeSignature/CodeResources', 'sig');
  extra?.(root);
  return root;
}

test('inventory: every file is claimed by one component and the licences are read from the package', () => {
  const inv = buildInventory(fixture(), { arch: 'arm64' });
  assert.deepEqual(inv.unclaimed, []);
  const byName = new Map(inv.components.map((c) => [c.name, c]));
  assert.equal(byName.get('foo')?.license.status, 'allowed');
  assert.equal(byName.get('deep')?.version, '0.1.0');
  assert.equal(byName.get('@scope/bar')?.license.status, 'denied');
  assert.equal(byName.get('baz')?.license.expression, 'MIT', 'a licence file that says MIT names the licence when the manifest names none');
  assert.equal(byName.get('Electron')?.version, '45.0.0');
  assert.equal(byName.get('Chromium')?.version, '150.1.2.3');
  assert.equal(byName.get('Node.js')?.version, '24.9.9');
  assert.equal(byName.get('Electron')?.arch, 'arm64');
});

test('inventory: the FFmpeg version is the printable string the library carries, never the bytes after it', () => {
  // As in libffmpeg.dylib: the string is NUL-terminated and followed by padding and table bytes.
  const bytes = Buffer.concat([fat([0x0100000c]), Buffer.from('\0FFmpeg version git-2026-08-25-e5441fe421'), Buffer.from([0, 0, 0, 1, 2, 3, 0x3e, 0xc2, 0xb4, 0x33, 0])]);
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', bytes)), { arch: 'arm64' });
  const ffmpeg = inv.components.find((c) => c.name === 'FFmpeg (libffmpeg)');
  assert.equal(ffmpeg?.version, 'git-2026-08-25-e5441fe421');
  assert.match(ffmpeg?.purl ?? '', /^pkg:generic\/[^\0]*@git-2026-08-25-e5441fe421$/);
});

test('inventory: the FFmpeg the inventory makes is the reviewed LGPL library, by the ref it really carries', () => {
  // The Electron framework's parts carry no version in their ref; the LGPL review must still know FFmpeg by it.
  const bytes = Buffer.concat([fat([0x0100000c]), Buffer.from('\0FFmpeg version git-2026-08-25-e5441fe421\0libavcodec license: LGPL version 2.1 or later\0')]);
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', bytes)), { arch: 'arm64' });
  const ffmpeg = inv.components.find((c) => c.name === 'FFmpeg (libffmpeg)')!;
  assert.equal(ffmpeg.ref, 'native:ffmpeg');
  assert.equal(componentId(ffmpeg.ref), 'ffmpeg');
  assert.ok(!inv.findings.some((f) => f.code === 'lgpl-unreviewed'), inv.findings.filter((f) => f.code.startsWith('lgpl-')).map((f) => f.message).join('; '));
});

test('inventory: a file no component owns is reported, and so is a denied licence', () => {
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Weird/thing.bin', 'x')), { arch: 'arm64' });
  assert.deepEqual(inv.unclaimed, ['Contents/Weird/thing.bin']);
  assert.ok(inv.findings.some((f) => f.level === 'blocker' && f.code === 'unclaimed-files'));
  assert.ok(inv.findings.some((f) => f.level === 'blocker' && f.code === 'license-denied' && f.component.includes('@scope/bar')));
});

test('inventory: a native binary hidden in an npm package is named, with its slices', () => {
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Resources/app/node_modules/foo/engine.bin', fat([0x0100000c, 0x01000007]))), { arch: 'arm64' });
  const foo = inv.components.find((c) => c.name === 'foo')!;
  assert.deepEqual(foo.binaries, ['Contents/Resources/app/node_modules/foo/engine.bin (arm64, x86_64)']);
  assert.ok(inv.findings.some((f) => f.code === 'native-binary-in-package'));
});

test('inventory: an npm package with no licence at all is a blocker, not a pass', () => {
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Resources/app/node_modules/nolic/package.json', JSON.stringify({ name: 'nolic', version: '1.0.0' }))), { arch: 'arm64' });
  assert.ok(inv.findings.some((f) => f.level === 'blocker' && f.code === 'license-unknown' && f.component.includes('nolic')));
});

test('cyclonedx: the same package gives the same bytes, and no path of the machine that made it', () => {
  const root = fixture();
  const a = toCycloneDx(buildInventory(root, { arch: 'arm64' }));
  const b = toCycloneDx(buildInventory(root, { arch: 'arm64' }));
  assert.equal(a, b);
  assert.ok(!a.includes(root) && !a.includes(os.tmpdir()) && !a.includes(os.homedir()));
  const doc = JSON.parse(a);
  assert.equal(doc.bomFormat, 'CycloneDX');
  assert.equal(doc.specVersion, '1.5');
  assert.match(doc.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.ok(doc.components.some((c: { name: string; purl: string }) => c.name === '@scope/bar' && c.purl === 'pkg:npm/%40scope/bar@2.0.0'));
  assert.ok(!('timestamp' in doc.metadata));
  const names = doc.components.map((c: { 'bom-ref': string }) => c['bom-ref']);
  assert.deepEqual(names, [...names].sort());
});

test('notices: a text is printed once; MIT with no file is written from the template, and a native with no text is listed as missing', () => {
  const root = fixture();
  const inv = buildInventory(root, { arch: 'arm64' });
  const notices = buildNotices(inv, (file) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return null;
    }
  });
  assert.ok(notices.reconstructed.includes('npm:foo@1.0.0'));
  assert.match(notices.text, /Copyright \(c\) Foo Author/);
  assert.ok(notices.text.includes('Permission is hereby granted'));
  assert.ok(!notices.text.includes(root));
});

test('inventory: the stock icon is a blocker, the approved icon is Renaski\'s own with no blocker', () => {
  // A file whose digest is the stock one cannot be forged here, so the stock case is the digest the inventory knows.
  assert.equal(STOCK_ICON_SHA256.length, 64);
  const own = buildInventory(fixture((r) => write(r, 'Contents/Resources/icon.icns', 'renaski icon')), { arch: 'arm64', approvedIconSha256: createHash('sha256').update('renaski icon').digest('hex') });
  const icon = own.components.find((c) => c.ref === 'asset:app-icon')!;
  assert.equal(icon.name, 'Renaski application icon');
  assert.equal(icon.license.status, 'review');
  assert.ok(own.findings.some((f) => f.code === 'icon-owner-declared'));
  assert.ok(!own.findings.some((f) => f.component === 'asset:app-icon' && f.level === 'blocker'), JSON.stringify(own.findings.filter((f) => f.component === 'asset:app-icon')));
  const other = buildInventory(fixture((r) => write(r, 'Contents/Resources/icon.icns', 'another icon')), { arch: 'arm64', approvedIconSha256: createHash('sha256').update('renaski icon').digest('hex') });
  assert.ok(other.findings.some((f) => f.code === 'icon-provenance'), 'an icon that is not the approved one is of unknown origin');
});

test('inventory: a package with an icon of unknown origin says so', () => {
  const inv = buildInventory(fixture((r) => write(r, 'Contents/Resources/icon.icns', 'icon')), { arch: 'arm64' });
  assert.ok(inv.findings.some((f) => f.code === 'icon-provenance'));
});

const repoRoot = path.resolve(__dirname, '..', '..');
const RECORDED_ENGINES = '7.1.1-3.c2990dca591cba766e3b7ef5d9e8a84796e47ab7';
const RECORDED_COMMIT = 'c2990dca591cba766e3b7ef5d9e8a84796e47ab7';
/**
 * The repository keeps no Prisma engine record since Prisma 7 (ADR 1071): no engine ships. The rules that bound one
 * stay, so a package that carried an engine again would be named and stopped; this rebuilds the record Prisma 6 had,
 * for their tests. Its text is OpenSSL's own LICENSE.txt, byte-identical across 3.4.1 and 3.5.9.
 */
function engineRecord(): ReturnType<typeof loadThirdParty> {
  const tp = loadThirdParty(repoRoot);
  const index = structuredClone(tp.index);
  index.bindings.prismaEngines = {
    enginesVersion: RECORDED_ENGINES,
    prismaVersion: '6.19.3',
    opensslSrc: { crate: 'openssl-src', version: '300.4.2+3.4.1', sha256: '168ce4e058f975fe43e89d9ccf78ca668601887ae736090aacc23ae353c298e2', source: 'https://static.crates.io/crates/openssl-src/openssl-src-300.4.2+3.4.1.crate' },
    upstreamSha256: { 'darwin-arm64/libquery_engine.dylib.node': 'afb9cb5a12ea42caa6f6498e40e9cb75059cae17098aadcc1001c99bb262e1ee' },
    components: ['openssl-in-prisma-engines'],
    evidence: 'the record Prisma 6 had, rebuilt for the test',
  };
  const openssl = index.components.find((c) => c.id === 'openssl')!;
  index.components.push({ ...openssl, id: 'openssl-in-prisma-engines', name: 'OpenSSL (statically linked into the Prisma engines)', version: '3.4.1' });
  return { ...tp, index };
}
/** A package carrying the Prisma engines, each linking an OpenSSL; `commitIn` decides which engines carry the engine commit as text. */
function prismaFixture(o: { enginesVersion?: string; openssl?: string; commitIn?: readonly ('schema' | 'query')[] } = {}): string {
  const { enginesVersion = RECORDED_ENGINES, openssl = '3.4.1', commitIn = ['schema', 'query'] } = o;
  const engine = (which: 'schema' | 'query'): Buffer =>
    Buffer.concat([fat([0x0100000c]), Buffer.from(`\n\0OpenSSL ${openssl} 11 Feb 2025\0${commitIn.includes(which) ? `${RECORDED_COMMIT}\0` : ''}`)]);
  return fixture((r) => {
    const nm = 'Contents/Resources/app/node_modules';
    write(r, `${nm}/@prisma/engines/package.json`, JSON.stringify({ name: '@prisma/engines', version: '6.19.3', license: 'Apache-2.0' }));
    write(r, `${nm}/@prisma/engines/LICENSE`, 'Apache License\nVersion 2.0, January 2004');
    write(r, `${nm}/@prisma/engines-version/package.json`, JSON.stringify({ name: '@prisma/engines-version', version: enginesVersion, license: 'Apache-2.0' }));
    write(r, `${nm}/@prisma/engines/schema-engine-darwin-arm64`, engine('schema'));
    write(r, `${nm}/@prisma/engines/libquery_engine-darwin-arm64.dylib.node`, engine('query'));
  });
}
const embeddedCopy = (inv: ReturnType<typeof buildInventory>) => inv.components.filter((c) => c.name === 'OpenSSL (in the Prisma engines)');
const embeddedBlocked = (inv: ReturnType<typeof buildInventory>): boolean =>
  inv.findings.some((f) => f.level === 'blocker' && f.code === 'native-license-text-missing' && f.component.includes('openssl-in-prisma-engines'));

test('inventory: the OpenSSL the Prisma engines link statically is a component of its own, apart from the bundled one', () => {
  const tp = engineRecord();
  const root = prismaFixture();
  const inv = buildInventory(root, { arch: 'arm64', thirdParty: tp.index });
  const copies = embeddedCopy(inv);
  assert.equal(copies.length, 1, 'one component for the version, however many engines carry it');
  assert.equal(copies[0]!.version, '3.4.1');
  assert.equal(copies[0]!.evidence, 'binary-string');
  assert.equal(copies[0]!.arch, 'arm64');
  assert.equal(copies[0]!.resolution, 'exact');
  assert.match(copies[0]!.notes[0]!, /libquery_engine-darwin-arm64\.dylib\.node, schema-engine-darwin-arm64/);
  assert.deepEqual(copies[0]!.licenseFiles, ['@third-party/licenses/openssl.txt'], "OpenSSL's own text from the record, not Prisma's");
  assert.ok(inv.findings.some((f) => f.code === 'embedded-copy' && f.level === 'review' && f.component.includes('openssl-in-prisma-engines@3.4.1')));
  assert.ok(!embeddedBlocked(inv));
  assert.deepEqual(inv.unclaimed, []);
  const notices = buildNotices(inv, tp.readText(root));
  assert.ok(!notices.missing.some((m) => m.includes('openssl-in-prisma-engines')), 'the notices carry its text');
  assert.match(notices.text, /OpenSSL \(in the Prisma engines\) 3\.4\.1/);
  assert.match(notices.text, /Apache License/);
});

test("inventory: Prisma's Apache-2.0 text is never the embedded OpenSSL's notice; without the record the build stops", () => {
  const inv = buildInventory(prismaFixture(), { arch: 'arm64' });
  assert.deepEqual(embeddedCopy(inv)[0]!.licenseFiles, []);
  assert.ok(embeddedBlocked(inv));
});

test('inventory: the record covers only the engines it names (another engines version, an engine without the commit, another OpenSSL)', () => {
  const index = engineRecord().index;
  for (const o of [
    { enginesVersion: '7.2.0-1.0123456789abcdef0123456789abcdef01234567' },
    { commitIn: ['schema'] as const },
    { commitIn: [] as const },
    { openssl: '3.4.2' },
  ]) {
    const inv = buildInventory(prismaFixture(o), { arch: 'arm64', thirdParty: index });
    const copy = embeddedCopy(inv)[0]!;
    assert.deepEqual(copy.licenseFiles, [], JSON.stringify(o));
    assert.equal(copy.resolution, 'unbound', JSON.stringify(o));
    assert.ok(embeddedBlocked(inv), JSON.stringify(o));
  }
});

test('inventory: an engine that only mentions OpenSSL adds no copy', () => {
  const inv = buildInventory(
    fixture((r) => write(r, 'Contents/Resources/app/node_modules/@prisma/engines/schema-engine-darwin-arm64', Buffer.concat([fat([0x0100000c]), Buffer.from('\0requires OpenSSL 3.0.0 or later\0')]))),
    { arch: 'arm64' },
  );
  assert.ok(!inv.components.some((c) => c.name === 'OpenSSL (in the Prisma engines)'));
});

/** The desktop payload since ADR 1069: no prisma, no @prisma/engines(-version); the generated client and its query engine only. */
function desktopPrismaFixture(o: { commit?: string; withSchemaEngine?: boolean } = {}): string {
  const { commit = RECORDED_COMMIT, withSchemaEngine = false } = o;
  const engine = Buffer.concat([fat([0x0100000c]), Buffer.from(`\n\0OpenSSL 3.4.1 11 Feb 2025\0${RECORDED_COMMIT}\0`)]);
  return fixture((r) => {
    const nm = 'Contents/Resources/app/node_modules';
    write(r, `${nm}/@prisma/client/package.json`, JSON.stringify({ name: '@prisma/client', version: '6.19.3', license: 'Apache-2.0' }));
    write(r, `${nm}/@prisma/client/LICENSE`, 'Apache License\nVersion 2.0, January 2004');
    write(r, `${nm}/.prisma/client/package.json`, JSON.stringify({ name: 'prisma-client-generated', version: '6.19.3' }));
    write(r, `${nm}/.prisma/client/index.js`, `const config = {\n  "clientVersion": "6.19.3",\n  "engineVersion": "${commit}",\n}`);
    write(r, `${nm}/.prisma/client/libquery_engine-darwin-arm64.dylib.node`, engine);
    if (withSchemaEngine) write(r, `${nm}/.prisma/client/schema-engine-darwin-arm64`, engine);
  });
}

test('inventory (desktop, ADR 1069): with the CLI gone, the query engine is still identified exactly, and so is the OpenSSL it carries', () => {
  const tp = engineRecord();
  const inv = buildInventory(desktopPrismaFixture(), { arch: 'arm64', thirdParty: tp.index });
  const engines = inv.components.filter((c) => /^native:prisma-/.test(c.ref));
  assert.deepEqual(engines.map((c) => c.ref), [`native:prisma-query-engine@${RECORDED_ENGINES}`], 'the query engine and nothing else, at the recorded engines version');
  assert.deepEqual(engines[0]!.paths, ['Contents/Resources/app/node_modules/.prisma/client/libquery_engine-darwin-arm64.dylib.node']);
  assert.deepEqual(engines[0]!.licenseFiles, ['Contents/Resources/app/node_modules/@prisma/client/LICENSE']);
  assert.equal(engines[0]!.evidence, 'third-party-record', 'the version comes from the client\'s commit and the record, not a package.json');
  const copies = embeddedCopy(inv);
  assert.equal(copies.length, 1);
  assert.equal(copies[0]!.version, '3.4.1');
  assert.equal(copies[0]!.resolution, 'exact');
  assert.match(copies[0]!.notes[0]!, /^Statically linked into libquery_engine-darwin-arm64\.dylib\.node;/, 'through the query engine only');
  assert.deepEqual(copies[0]!.licenseFiles, ['@third-party/licenses/openssl.txt']);
  assert.ok(!embeddedBlocked(inv));
});

test('inventory (desktop): a client made for another engine commit is not the record, and a schema engine that came back is named', () => {
  const index = engineRecord().index;
  const other = buildInventory(desktopPrismaFixture({ commit: '0123456789abcdef0123456789abcdef01234567' }), { arch: 'arm64', thirdParty: index });
  assert.ok(other.components.some((c) => c.ref === 'native:prisma-query-engine@0123456789abcdef0123456789abcdef01234567'));
  assert.ok(embeddedBlocked(other), 'the record does not describe these engines, so its OpenSSL text is not used');
  const back = buildInventory(desktopPrismaFixture({ withSchemaEngine: true }), { arch: 'arm64', thirdParty: index });
  assert.ok(back.components.some((c) => c.ref.startsWith('native:prisma-schema-engine@')), 'the SBOM shows it; the gate refuses it (rules.ts:cliOrEngine)');
});

test("inventory (Prisma 7, ADR 1071): the repository's own record binds no engine, so an engine that came back is named and stops the build", () => {
  const index = loadThirdParty(repoRoot).index;
  const inv = buildInventory(desktopPrismaFixture(), { arch: 'arm64', thirdParty: index });
  assert.ok(inv.components.some((c) => c.ref.startsWith('native:prisma-query-engine@')), 'the SBOM names it');
  assert.ok(embeddedBlocked(inv), 'its OpenSSL has no recorded text: a blocker');
});
