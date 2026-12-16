import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { devDockIcon, shellDataDir } from './desktop-shell/policy';

/*
 * The desktop app's identity is pinned (ADR 1064, P3-0; the permanent bundle id
 * since the identity PR after P3-M1 B2a): a build, a Keychain service and a data
 * folder carry these names, and changing one by accident would orphan an
 * install's data or make two installs share one. Changing them is a decision,
 * and this test is where it is made visible.
 */

const root = path.resolve(__dirname, '..');
const builder = createRequire(__filename)(path.join(root, 'desktop', 'electron-builder.config.cjs')) as { appId: string; productName: string; copyright: string; mac: { category: string } };

test('identity: the permanent bundle id and product name are the pinned ones', () => {
  assert.equal(builder.appId, 'io.github.kereneyal.renaski');
  assert.equal(builder.productName, 'Renaski');
  assert.equal(builder.mac.category, 'public.app-category.productivity');
});

test('identity: the build is given Renaski\'s own icon, the one the icon record binds, never the stock icon', () => {
  const cfg = builder as unknown as { mac: { icon?: string } };
  assert.equal(cfg.mac.icon, path.join(root, 'desktop', 'icon', 'Renaski.icns'));
  const record = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'icon', 'icon.json'), 'utf8')) as { icnsSha256: string };
  assert.notEqual(record.icnsSha256, '7b48fad054d8e926725a23b6de421dc3d29f918455d452e3bb1a26bead8f29b9');
  assert.equal(devDockIcon(false, 'darwin', root), path.join(root, 'desktop', 'icon', 'Renaski-1024.png'), 'the development shell shows the same icon');
  assert.equal(devDockIcon(true, 'darwin', root), null, 'a packaged app takes its own icon.icns');
  assert.equal(devDockIcon(false, 'win32', root), null);
});

test('identity: the development shell is never built under the production identifier', () => {
  // `desktop/package.json` is the development shell: its own product name, and no electron-builder block of its own,
  // so nothing can package it as the production app.
  const dev = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'package.json'), 'utf8')) as { productName: string; build?: unknown };
  assert.equal(dev.productName, 'Renaski Desktop Dev');
  assert.equal(dev.build, undefined);
  assert.notEqual(dev.productName, builder.productName);
});

test('identity: the data folders and the root package keep their names', () => {
  assert.equal(shellDataDir('/x', 'production', 'release', undefined), '/x/Renaski Desktop');
  assert.equal(shellDataDir('/x', 'development', 'release', undefined), '/x/Renaski Desktop Dev');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { name: string; license: string };
  assert.equal(pkg.name, 'renaski');
  assert.equal(pkg.license, 'MIT');
});

test('identity: the copyright line keeps the upstream author beside the fork\'s holders', () => {
  assert.match(builder.copyright, /Nazar Boyko/);
  assert.match(builder.copyright, /Renaski contributors/);
  const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
  assert.match(license, /Copyright \(c\) 2026 Nazar Boyko/);
});
