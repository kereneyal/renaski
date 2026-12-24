import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseBuildInfo, type BuildInfo } from './build-info';
import { classify, ManifestSchema } from './publish/plan';
import {
  channelOf,
  checkDue,
  installKind,
  MANUAL_MIN_GAP_MS,
  manualThrottled,
  NOTES_MAX_CHARS,
  parseChanges,
  parseLeftRight,
  parseLsRemote,
  readUpdateState,
  remoteSlug,
  safeReleaseUrl,
  sidebarFlag,
  trimNotes,
  updateStatus,
  type StatusInput,
  type StoredCheck,
} from './update-status';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const NOW = new Date('2026-12-24T12:00:00Z');
const HOUR = 60 * 60 * 1000;

const build = (commit: string | null, builtAt = '2026-12-24T08:00:00.000Z', version = '2.63.12'): BuildInfo => ({ version, commit, dirty: false, builtAt });

function devCheck(over: Partial<StoredCheck> = {}): StoredCheck {
  return {
    channel: 'development',
    checkedAt: new Date(NOW.getTime() - HOUR).toISOString(),
    outcome: 'ok',
    latest: null,
    releaseUrl: null,
    notes: null,
    remote: 'owner/repo',
    remoteCommit: A,
    baseCommit: A,
    behind: 0,
    ahead: 0,
    changes: [],
    ...over,
  };
}

function stableCheck(over: Partial<StoredCheck> = {}): StoredCheck {
  return { ...devCheck(), channel: 'stable', remoteCommit: null, baseCommit: null, behind: null, ahead: null, latest: '2.63.12', ...over };
}

function dev(over: Partial<StatusInput> = {}, last: StoredCheck | null = devCheck()): StatusInput {
  return {
    channel: 'development',
    running: build(A),
    built: build(A),
    source: { head: A, dirty: false, version: '2.63.12' },
    appVersion: '2.63.12',
    migrations: { kind: 'current' },
    state: { intervalHours: 24, last },
    now: NOW,
    ...over,
  };
}

function stable(over: Partial<StatusInput> = {}, last: StoredCheck | null = stableCheck()): StatusInput {
  return { ...dev({}, last), channel: 'stable', running: build(null), built: build(null), source: null, ...over };
}

test('development: the running build equals the remote main and nothing else waits, so it is up to date', () => {
  const s = updateStatus(dev());
  assert.deepEqual(s.conditions, ['up_to_date']);
  assert.equal(s.verified, true);
});

test('development: the remote main is newer, with the commits counted', () => {
  const s = updateStatus(dev({}, devCheck({ remoteCommit: B, behind: 3, ahead: 0 })));
  assert.deepEqual(s.conditions, ['update_available']);
  assert.equal(sidebarFlag(s), 'update');
});

test('development: a remote commit this checkout has not fetched is newer, uncounted', () => {
  const s = updateStatus(dev({}, devCheck({ remoteCommit: B, behind: null, ahead: null })));
  assert.deepEqual(s.conditions, ['update_available']);
});

test('development: the checkout is newer than the running build: rebuild, not update', () => {
  const s = updateStatus(dev({ source: { head: B, dirty: false, version: '2.63.12' } }, devCheck({ remoteCommit: A, baseCommit: B, behind: 0, ahead: 2 })));
  assert.deepEqual(s.conditions, ['rebuild_required']);
  assert.equal(sidebarFlag(s), 'action');
});

test('development: a newer build on disk than the one running is a restart, not a rebuild', () => {
  const s = updateStatus(dev({ built: build(B, '2026-12-24T10:00:00.000Z'), source: { head: B, dirty: false, version: '2.63.12' } }, devCheck({ remoteCommit: B, baseCommit: B })));
  assert.deepEqual(s.conditions, ['restart_required']);
});

test('development: a changed package version not built yet asks for a rebuild', () => {
  const s = updateStatus(dev({ source: { head: A, dirty: false, version: '2.64.0' } }));
  assert.ok(s.conditions.includes('rebuild_required'));
});

test('development: local changes and a diverged branch are both said, with the update', () => {
  const s = updateStatus(dev({ source: { head: A, dirty: true, version: '2.63.12' } }, devCheck({ remoteCommit: B, behind: 2, ahead: 1 })));
  assert.deepEqual(s.conditions, ['update_available', 'local_changes', 'diverged']);
});

test('development: HEAD moved since the check, so its counts say nothing and the status is unknown', () => {
  const s = updateStatus(dev({ source: { head: C, dirty: false, version: '2.63.12' }, built: build(C), running: build(C) }, devCheck({ remoteCommit: B, baseCommit: A, behind: 4 })));
  assert.deepEqual(s.conditions, ['unknown']);
});

test('a pending or interrupted migration is reported, and blocks "up to date"', () => {
  assert.deepEqual(updateStatus(dev({ migrations: { kind: 'upgrade', pending: ['x'], applied: 3 } })).conditions, ['migration_pending']);
  assert.deepEqual(updateStatus(dev({ migrations: { kind: 'interrupted', failed: ['x'] } })).conditions, ['migration_pending']);
  // Unreadable: nothing is claimed about it.
  assert.deepEqual(updateStatus(dev({ migrations: null })).conditions, ['up_to_date']);
});

test('stable: a newer published release is an update; the same one is up to date', () => {
  assert.deepEqual(updateStatus(stable({}, stableCheck({ latest: '2.64.0' }))).conditions, ['update_available']);
  assert.deepEqual(updateStatus(stable({}, stableCheck({ latest: '2.63.12' }))).conditions, ['up_to_date']);
  // An older release (this build is ahead of what is published) is not an update either.
  assert.deepEqual(updateStatus(stable({}, stableCheck({ latest: '2.60.0' }))).conditions, ['up_to_date']);
  // No release published yet: up to date with nothing.
  assert.deepEqual(updateStatus(stable({}, stableCheck({ latest: null }))).conditions, ['up_to_date']);
});

test('offline and failed checks never read as up to date', () => {
  assert.deepEqual(updateStatus(stable({}, stableCheck({ outcome: 'offline' }))).conditions, ['offline']);
  assert.deepEqual(updateStatus(stable({}, stableCheck({ outcome: 'failed' }))).conditions, ['check_failed']);
  assert.deepEqual(updateStatus(dev({}, devCheck({ outcome: 'offline' }))).conditions, ['offline']);
  assert.deepEqual(updateStatus(stable({}, null)).conditions, ['unknown']);
});

test('a check older than its interval is last known, not verified', () => {
  const old = stableCheck({ checkedAt: new Date(NOW.getTime() - 25 * HOUR).toISOString() });
  const s = updateStatus(stable({}, old));
  assert.deepEqual(s.conditions, ['unknown']);
  assert.equal(s.verified, false);
  assert.equal(s.lastKnownUpToDate, true);
  // A last-known update is still said.
  assert.deepEqual(updateStatus(stable({}, { ...old, latest: '3.0.0' })).conditions, ['update_available']);
  // A weekly interval keeps the same answer verified.
  assert.deepEqual(updateStatus(stable({ state: { intervalHours: 168, last: old } })).conditions, ['up_to_date']);
});

test('a check made on the other channel is not read', () => {
  assert.deepEqual(updateStatus(stable({}, devCheck())).conditions, ['unknown']);
});

test('automatic checks: off, then due by the interval; a clock moved back looks again', () => {
  const state = readUpdateState({ intervalHours: 24, last: stableCheck() });
  assert.equal(checkDue(state, NOW, false), false);
  assert.equal(checkDue(state, NOW, true), false);
  assert.equal(checkDue(state, new Date(NOW.getTime() + 24 * HOUR), true), true);
  assert.equal(checkDue(readUpdateState(null), NOW, true), true);
  assert.equal(checkDue({ ...state, last: stableCheck({ checkedAt: new Date(NOW.getTime() + HOUR).toISOString() }) }, NOW, true), true);
});

test('a manual check within a minute of the last reuses it', () => {
  const at = (ms: number) => readUpdateState({ last: stableCheck({ checkedAt: new Date(NOW.getTime() - ms).toISOString() }) });
  assert.equal(manualThrottled(at(10_000), NOW), true);
  assert.equal(manualThrottled(at(MANUAL_MIN_GAP_MS), NOW), false);
  assert.equal(manualThrottled(readUpdateState(null), NOW), false);
});

test('a stored state this build does not read is a fresh one, never a throw', () => {
  assert.deepEqual(readUpdateState({ intervalHours: 5, last: { channel: 'nope' } }), { intervalHours: 24, last: null });
  assert.deepEqual(readUpdateState('garbage'), { intervalHours: 24, last: null });
});

test('install kind and channel: only a git checkout follows a remote; a desktop app follows releases', () => {
  assert.equal(installKind({ desktop: true, gitCheckout: true, container: false }), 'desktop');
  assert.equal(installKind({ desktop: false, gitCheckout: true, container: false }), 'source');
  assert.equal(installKind({ desktop: false, gitCheckout: false, container: true }), 'server');
  assert.equal(installKind({ desktop: false, gitCheckout: false, container: false }), 'unknown');
  assert.equal(channelOf('source'), 'development');
  assert.equal(channelOf('desktop'), 'stable');
  assert.equal(channelOf('server'), 'stable');
});

test('git output is parsed strictly', () => {
  assert.equal(parseLsRemote(`${A}\trefs/heads/main\n`), A);
  assert.equal(parseLsRemote(`${A}\trefs/heads/mainline\n`), null);
  assert.equal(parseLsRemote(''), null);
  assert.deepEqual(parseLeftRight('2\t5\n'), { ahead: 2, behind: 5 });
  assert.equal(parseLeftRight('x'), null);
  const log = `Merge pull request #259 from someone/branch\x1fApplication pack: Prepare anyway\n\x1e\nFix a typo\x1f\x1e`;
  assert.deepEqual(parseChanges(log), ['Application pack: Prepare anyway (#259)', 'Fix a typo']);
});

test('a remote is shown as owner/repo, with a token in its address dropped', () => {
  assert.equal(remoteSlug('https://x-access-token:secret@github.com/owner/repo.git'), 'owner/repo');
  assert.equal(remoteSlug('git@github.com:owner/repo.git'), 'owner/repo');
  assert.equal(remoteSlug('https://gitlab.example/owner/repo'), null);
  assert.equal(remoteSlug(null), null);
});

test('release notes are trimmed text, and a release link must be the repository own release page', () => {
  assert.equal(trimNotes('  \r\n'), null);
  assert.equal(trimNotes('x'.repeat(NOTES_MAX_CHARS + 50))!.length, NOTES_MAX_CHARS);
  assert.equal(safeReleaseUrl('https://github.com/owner/repo/releases/tag/v2.64.0', 'owner/repo'), 'https://github.com/owner/repo/releases/tag/v2.64.0');
  assert.equal(safeReleaseUrl('https://github.com/other/repo/releases/tag/v2.64.0', 'owner/repo'), null);
  assert.equal(safeReleaseUrl('javascript:alert(1)', 'owner/repo'), null);
});

test('build info: a malformed or partial file is Unknown field by field, never a guess', () => {
  assert.deepEqual(parseBuildInfo(null), { version: null, commit: null, dirty: null, builtAt: null });
  assert.deepEqual(parseBuildInfo('{'), { version: null, commit: null, dirty: null, builtAt: null });
  assert.deepEqual(parseBuildInfo(JSON.stringify({ version: '2.63.12', commit: 'short', builtAt: 'yesterday' })), { version: '2.63.12', commit: null, dirty: null, builtAt: null });
});

// The checks are read-only: the git layer runs fixed argument lists through execFile, never a shell, and no command that writes.
test('the update check never runs a git command that changes the checkout', () => {
  const src = readFileSync(path.join(__dirname, 'update-git.ts'), 'utf8');
  assert.doesNotMatch(src, /\bexec\(|execSync|spawn|shell:\s*true/);
  const commands = [...src.matchAll(/git\(\[\s*'([a-z-]+)'(?:,\s*'([a-z-]+)')?/g)].map((m) => (m[1] === '--no-optional-locks' ? m[2] : m[1]));
  assert.deepEqual([...new Set(commands)].sort(), ['cat-file', 'log', 'ls-remote', 'remote', 'rev-list', 'rev-parse', 'status']);
  for (const file of ['update-git.ts', 'update-check.ts']) {
    assert.doesNotMatch(readFileSync(path.join(__dirname, file), 'utf8'), /'(?:fetch|pull|merge|checkout|reset|push|rebase|clean|stash|commit)'/);
  }
});

// What a release check sends: the URL and an Accept header, nothing about the person.
test('the release check sends no personal data, and asks only the repository package.json names', () => {
  const src = readFileSync(path.join(__dirname, 'update-check.ts'), 'utf8');
  assert.match(src, /fetchWithRetry\(url, \{ init: \{ headers: \{ Accept: 'application\/vnd\.github\+json' \} \} \}\)/);
  assert.doesNotMatch(src, /method:\s*'(?:POST|PUT|PATCH)'|init:\s*\{[^}]*\bbody\b/);
});

// The private repository's name is never written here: it is read off this checkout's own remote, and the test
// stands down where there is none to protect — the public snapshot carries no manifest, and its remote is public.
test('no file the public snapshot publishes names the repository it is exported from', (t) => {
  const root = path.join(__dirname, '..');
  const manifestFile = path.join(root, 'publish', 'manifest.json');
  if (!existsSync(manifestFile)) return t.skip('no publication manifest here');
  let origin: string | null = null;
  try {
    origin = remoteSlug(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim());
  } catch {
    origin = null;
  }
  const publicRepo = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { repository?: { url?: string } }).repository?.url ?? '';
  if (!origin || remoteSlug(publicRepo) === origin) return t.skip('this checkout is not the private source');
  const name = origin.split('/')[1]!;
  const manifest = ManifestSchema.parse(JSON.parse(readFileSync(manifestFile, 'utf8')));
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const leaking = files.filter((f) => {
    if (classify(f, manifest) !== 'include' || !/\.(?:ts|tsx|cjs|mjs|js|json|md|yml|yaml|sql|prisma)$/.test(f)) return false;
    return readFileSync(path.join(root, f), 'utf8').includes(name);
  });
  assert.deepEqual(leaking, []);
});
