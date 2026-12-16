import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { isolationProblems, legacyDataDir, type IsolationContext, type PathProbe } from './desktop-mode';

/*
 * ADR 1064, P1-1: the isolation check follows links. Every folder below is
 * made for the test in a temporary directory, under a made-up home; the
 * "legacy" folder is synthetic and holds one marker file. On macOS the
 * temporary directory itself sits behind a link (/var → /private/var), so a
 * harmless parent link is exercised by every case.
 */

const root = mkdtempSync(path.join(tmpdir(), 'renaski-p11-links-'));
after(() => rmSync(root, { recursive: true, force: true }));
const skip = process.platform === 'win32' ? 'symbolic links need privileges on Windows' : false;

let n = 0;
/** A fresh made-up home, its synthetic legacy folder holding a marker, and the context the check runs in. */
function sandbox() {
  const home = path.join(root, `home-${++n}`);
  mkdirSync(home, { recursive: true });
  const ctx: IsolationContext = { platform: process.platform, home, underLauncher: false };
  const legacy = legacyDataDir(process.platform, {}, home);
  const support = path.dirname(legacy);
  return { home, ctx, legacy, support };
}
function makeLegacy(legacy: string): void {
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(legacy, 'synthetic-marker'), 'not real data');
}
const dev = (dir?: string): NodeJS.ProcessEnv => ({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'development', ...(dir && { APPLYPACK_DATA_DIR: dir }) });
const prodName = 'Renaski Desktop';
const devName = 'Renaski Desktop Dev';

describe('the desktop data folder, as the file system opens it', { skip }, () => {
  it('a first run, where nothing exists yet, passes and creates nothing', () => {
    const { ctx, home } = sandbox();
    assert.deepEqual(isolationProblems(dev(), ctx), []);
    assert.deepEqual(readdirSync(home), []);
  });

  it('an existing real folder passes, and so does one under a harmless linked parent', () => {
    const { ctx, support } = sandbox();
    mkdirSync(path.join(support, devName), { recursive: true });
    assert.deepEqual(isolationProblems(dev(), ctx), []);
    const real = path.join(root, `real-${n}`);
    mkdirSync(real);
    const linked = path.join(root, `linked-${n}`);
    symlinkSync(real, linked);
    assert.deepEqual(isolationProblems(dev(path.join(linked, devName)), ctx), []);
  });

  it('refused: the folder itself is a link to the legacy folder', () => {
    const { ctx, legacy } = sandbox();
    makeLegacy(legacy);
    const alias = path.join(root, `alias-${n}`, devName);
    mkdirSync(path.dirname(alias));
    symlinkSync(legacy, alias);
    const problems = isolationProblems(dev(alias), ctx);
    assert.ok(problems.includes('the data folder is a link; it must be a real folder'), JSON.stringify(problems));
    assert.ok(problems.includes("the data folder is, or overlaps, the legacy install's data folder"), JSON.stringify(problems));
    assert.deepEqual(readdirSync(legacy), ['synthetic-marker'], 'the legacy folder is untouched');
  });

  it('refused: a parent is a link into the legacy folder, though the folder itself does not exist yet', () => {
    const { ctx, legacy } = sandbox();
    makeLegacy(legacy);
    const parentAlias = path.join(root, `parent-alias-${n}`);
    symlinkSync(legacy, parentAlias);
    const problems = isolationProblems(dev(path.join(parentAlias, devName)), ctx);
    assert.ok(problems.includes("the data folder is, or overlaps, the legacy install's data folder"), JSON.stringify(problems));
    assert.deepEqual(readdirSync(legacy), ['synthetic-marker']);
  });

  it('refused: development’s folder is a link to production’s, under its own name', () => {
    const { ctx, support } = sandbox();
    mkdirSync(path.join(support, prodName), { recursive: true });
    symlinkSync(path.join(support, prodName), path.join(support, devName));
    const problems = isolationProblems(dev(), ctx);
    assert.ok(problems.includes('the data folder is a link; it must be a real folder'), JSON.stringify(problems));
    assert.ok(problems.includes("the data folder is, or overlaps, the production desktop app's data folder"), JSON.stringify(problems));
  });

  it('refused: a link to nothing, as the folder or as a parent; a file where a folder belongs', () => {
    const { ctx } = sandbox();
    const dangling = path.join(root, `dangling-${n}`, devName);
    mkdirSync(path.dirname(dangling));
    symlinkSync(path.join(root, 'nowhere', `x-${n}`), dangling);
    assert.ok(isolationProblems(dev(dangling), ctx).some((p) => /link/.test(p)));
    const danglingParent = path.join(root, `dangling-parent-${n}`);
    symlinkSync(path.join(root, 'nowhere', `y-${n}`), danglingParent);
    assert.ok(isolationProblems(dev(path.join(danglingParent, devName)), ctx).some((p) => /link to nothing/.test(p)));
    const file = path.join(root, `file-${n}`);
    writeFileSync(file, 'synthetic');
    assert.ok(isolationProblems(dev(path.join(file, devName)), ctx).some((p) => /file, not a folder/.test(p)));
    const fileAsDir = path.join(root, `as-dir-${n}`, devName);
    mkdirSync(path.dirname(fileAsDir));
    writeFileSync(fileAsDir, 'synthetic');
    assert.ok(isolationProblems(dev(fileAsDir), ctx).some((p) => /is a file, not a folder/.test(p)));
  });

  it('refused: the file system cannot answer (permission, I/O) — the check fails closed', () => {
    const { ctx } = sandbox();
    const failing: PathProbe = {
      realpath: () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
      lstat: () => null,
    };
    const problems = isolationProblems(dev(), { ...ctx, probe: failing });
    assert.ok(problems.includes('the data folder could not be checked: the file system did not answer about it'), JSON.stringify(problems));
  });
});

describe('npm start, as the file system opens its folder', { skip }, () => {
  it('passes for its own folder, moved or linked to another disk, as before', () => {
    const { ctx, legacy } = sandbox();
    assert.deepEqual(isolationProblems({}, ctx), []);
    makeLegacy(legacy);
    assert.deepEqual(isolationProblems({}, ctx), []);
    const otherDisk = path.join(root, `other-disk-${n}`);
    mkdirSync(otherDisk);
    const linked = path.join(root, `moved-${n}`);
    symlinkSync(otherDisk, linked);
    assert.deepEqual(isolationProblems({ APPLYPACK_DATA_DIR: linked }, ctx), []);
  });

  it('refused: its folder, or the folder it was moved to, is a link into a desktop app’s folder', () => {
    const { ctx, legacy, support } = sandbox();
    mkdirSync(path.join(support, devName), { recursive: true });
    symlinkSync(path.join(support, devName), legacy);
    assert.ok(isolationProblems({}, ctx).includes("the data folder leads into the development desktop app's data folder"));
    mkdirSync(path.join(support, prodName), { recursive: true });
    const innocentName = path.join(root, `store-${n}`);
    symlinkSync(path.join(support, prodName), innocentName);
    const problems = isolationProblems({ APPLYPACK_DATA_DIR: innocentName }, { ...ctx, home: path.join(root, `elsewhere-${n}`) });
    assert.ok(problems.includes("the data folder leads into a desktop app's data folder"), JSON.stringify(problems));
  });
});
