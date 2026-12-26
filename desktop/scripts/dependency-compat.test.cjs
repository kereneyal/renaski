const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { FileMatcher } = require('app-builder-lib/out/fileMatcher');
const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'));
const gypRequire = createRequire(require.resolve('node-gyp/package.json'));
const universalRequire = createRequire(require.resolve('@electron/universal'));

test('patched archive dependencies retain create/extract behavior used by desktop tooling', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'renaski-dependency-compat-'));
  try {
    const source = path.join(root, 'source');
    const output = path.join(root, 'output');
    const archive = path.join(root, 'synthetic.tar.gz');
    await fs.mkdir(source);
    await fs.mkdir(output);
    await fs.writeFile(path.join(source, 'sample.txt'), 'synthetic fixture');
    const builderTar = builderRequire('tar');
    const gypTar = gypRequire('tar');
    await builderTar.create({ cwd: root, file: archive, gzip: true }, ['source']);
    await gypTar.extract({ cwd: output, file: archive, strip: 1 });
    assert.equal(await fs.readFile(path.join(output, 'sample.txt'), 'utf8'), 'synthetic fixture');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('patched minimatch retains electron-builder and universal file matching', () => {
  const matcher = new FileMatcher('/synthetic/input', '/synthetic/output', (value) => value, ['dist', '!dist/**/*.map']);
  const parsed = [];
  matcher.computeParsedPatterns(parsed);
  assert.ok(parsed.some((p) => p.match('dist/main.js')));
  assert.ok(parsed.some((p) => p.negate && !p.match('dist/main.js.map')));
  assert.equal(universalRequire('minimatch').minimatch('framework/Contents/Info.plist', '*.plist', { matchBase: true }), true);
});

test('patched semver retains release version handling in electron-builder', () => {
  const semver = builderRequire('semver');
  assert.equal(semver.valid('2.63.12'), '2.63.12');
  assert.equal(semver.satisfies('45.6.1', '^45.0.0'), true);
  assert.equal(semver.prerelease('2.63.12-rc.1')[0], 'rc');
});
