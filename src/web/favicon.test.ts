import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FAVICON_HREF, faviconHref } from './favicon';
import { APPROVED_MEDIA } from '../packaging/rules';

const SYMBOL = 'src/web/public/brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg';
const ROOT = join(__dirname, '..', '..');

test('the favicon is the approved Quantum Sphinx symbol, byte for byte', () => {
  const bytes = readFileSync(join(ROOT, SYMBOL));
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha, APPROVED_MEDIA.get(SYMBOL));
  assert.equal(sha, '55c917bbcb3d9ee98d3a8cc915f2c832466ec5c3b3b2352ddc89e5c8a1c7c87a');
  assert.equal(FAVICON_HREF, `/static/brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg?v=${sha.slice(0, 12)}`);
});

test('the address follows the bytes, not the version', () => {
  const a = faviconHref(new TextEncoder().encode('<svg/>'));
  const b = faviconHref(new TextEncoder().encode('<svg />'));
  assert.notEqual(a, b);
  assert.equal(a, faviconHref(new TextEncoder().encode('<svg/>')));
  assert.match(a, /\?v=[0-9a-f]{12}$/);
});

test('the layout registers the symbol as an SVG icon and nothing else', () => {
  const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');
  const icons = layout.match(/<link rel="icon"[^>]*>/g) ?? [];
  assert.deepEqual(icons, ['<link rel="icon" type="image/svg+xml" href={FAVICON_HREF} />']);
});

/** Every dashboard source file: no page may register the legacy mark as a tab icon again. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'vendor' ? [] : sources(path);
    return /\.(tsx?|mjs|html)$/.test(name) && !name.endsWith('.test.ts') ? [path] : [];
  });
}

test('no page uses the legacy renaski-mark.png as its favicon', () => {
  for (const file of sources(__dirname)) {
    const text = readFileSync(file, 'utf8');
    for (const link of text.match(/<link[^>]*rel=["'](?:shortcut )?icon["'][^>]*>/g) ?? []) {
      assert.doesNotMatch(link, /renaski-mark/, `${file}: ${link}`);
    }
    assert.doesNotMatch(text, /rel=["'](?:shortcut )?icon["'][^\n]*renaski-mark/, file);
  }
});
