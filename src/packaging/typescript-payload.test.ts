import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { termMatcher } from './private-terms';
import { forbiddenPath, typeScriptToolchain } from './rules';
import { scanPackage, type PackageFile } from './scan';
import { pruneTypeScript, typeScriptLeft } from './typescript-prune-io';

const SYNTHETIC_TERMS = ['Zebrafinch Quillworth', 'Moonquarry Saltwhistle'];
const terms = () => termMatcher(SYNTHETIC_TERMS);
const file = (p: string, text: string): PackageFile => ({ path: p, data: Buffer.from(text) });
const APP = 'Renaski.app/Contents/Resources/app';

test('typescript: the compiler and every native @typescript/typescript-* package are forbidden paths, by where they sit', () => {
  const refused = [
    'node_modules/typescript/package.json',
    'node_modules/typescript/lib/tsc.js',
    'node_modules/typescript',
    'node_modules/@typescript/typescript-darwin-x64/lib/tsc',
    'node_modules/@typescript/typescript-darwin-arm64/lib/tsc',
    'node_modules/@typescript/typescript-linux-x64/lib/tsc',
    'node_modules/@typescript/typescript-win32-x64/lib/tsc.exe',
    `${APP}/node_modules/typescript/bin/tsc`,
    `${APP}/node_modules/@typescript/typescript-darwin-x64/package.json`,
    'node_modules/@prisma/client/node_modules/typescript/lib/tsc.js',
    'node_modules/.bin/tsc',
    'node_modules/.bin/tsserver',
  ];
  for (const p of refused) {
    assert.ok(typeScriptToolchain(p), `${p} is the TypeScript compiler`);
    assert.match(forbiddenPath(p) ?? '', /forbidden: the TypeScript compiler/, p);
  }
  const allowed = [
    'node_modules/@typescript-eslint/parser/dist/index.js',
    'node_modules/typescript-event-target/index.js',
    'node_modules/@types/node/index.d.ts',
    'node_modules/zod/index.js',
    'dist/typescript.js',
    'src/web/public/typescript-note.txt',
    'node_modules/.bin/tsx',
  ];
  for (const p of allowed) assert.equal(typeScriptToolchain(p), null, `${p} is not the TypeScript compiler`);
});

test('typescript: the gate refuses a payload that carries typescript, the x64 native package or the arm64 one', () => {
  const clean = (): PackageFile[] => [file('package.json', '{"name":"renaski","version":"0.0.0"}'), file('dist/index.js', 'console.log("synthetic");\n'), file('node_modules/zod/index.js', 'export {};\n')];
  const ok = scanPackage(clean(), terms());
  assert.equal(ok.status, 'clean', 'a payload without the compiler passes');
  for (const extra of ['node_modules/typescript/lib/tsc.js', 'node_modules/@typescript/typescript-darwin-x64/lib/tsc', 'node_modules/@typescript/typescript-darwin-arm64/lib/tsc']) {
    const result = scanPackage([...clean(), file(extra, '\u0000native')], terms());
    assert.equal(result.status, 'blocked', extra);
    assert.ok(result.findings.some((f) => f.path === extra && /TypeScript compiler/.test(f.rule)), extra);
  }
});

const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function install(files: Record<string, string>, links: Record<string, string> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-ts-prune-'));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  for (const [rel, target] of Object.entries(links)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.symlinkSync(target, path.join(root, rel));
  }
  return root;
}

test('typescript prune: removes the compiler, both native packages, nested copies and the launchers, and nothing else', () => {
  const root = install(
    {
      'node_modules/typescript/package.json': '{"name":"typescript","version":"7.0.2"}',
      'node_modules/typescript/bin/tsc': '#!/usr/bin/env node\n',
      'node_modules/@typescript/typescript-darwin-x64/lib/tsc': 'native',
      'node_modules/@typescript/typescript-darwin-arm64/lib/tsc': 'native',
      'node_modules/@prisma/client/node_modules/typescript/package.json': '{}',
      'node_modules/@prisma/client/package.json': '{"name":"@prisma/client"}',
      'node_modules/@typescript-eslint/parser/package.json': '{}',
      'node_modules/typescript-event-target/package.json': '{}',
      'node_modules/zod/package.json': '{}',
    },
    { 'node_modules/.bin/tsc': '../typescript/bin/tsc' },
  );
  assert.equal(typeScriptLeft(root).length, 5);
  const report = pruneTypeScript(root);
  assert.deepEqual(report.removed, [
    'node_modules/.bin/tsc',
    'node_modules/@prisma/client/node_modules/typescript',
    'node_modules/@typescript/typescript-darwin-arm64',
    'node_modules/@typescript/typescript-darwin-x64',
    'node_modules/typescript',
  ]);
  assert.ok(report.bytes > 0);
  assert.deepEqual(typeScriptLeft(root), []);
  assert.ok(!fs.existsSync(path.join(root, 'node_modules/@typescript')), 'the emptied @typescript scope goes too');
  for (const kept of ['node_modules/@prisma/client/package.json', 'node_modules/@typescript-eslint/parser/package.json', 'node_modules/typescript-event-target/package.json', 'node_modules/zod/package.json']) {
    assert.ok(fs.existsSync(path.join(root, kept)), `${kept} stays`);
  }
});

test('typescript prune: an install without the compiler is left as it was', () => {
  const root = install({ 'node_modules/zod/package.json': '{}', 'node_modules/@prisma/client/package.json': '{}' });
  assert.deepEqual(pruneTypeScript(root), { removed: [], bytes: 0 });
  assert.ok(fs.existsSync(path.join(root, 'node_modules/zod/package.json')));
});
