import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// scripts/ci-lane.mjs runs before `npm ci`, so it is plain JavaScript; its
// rules are held here (ADR 1080).
// @ts-expect-error — plain JS with no declaration file; its shape is asserted below.
const lane = import('../scripts/ci-lane.mjs') as Promise<{
  isLightPath: (file: string) => boolean;
  laneFor: (facts: {
    event: string;
    ref: string;
    draft: boolean;
    changed: string[] | null;
    recorded: { full: boolean; light: boolean };
    drillDone: boolean;
  }) => { lane: string; reason: string };
  provesTree: (
    artifact: { expired: boolean; workflow_run?: { repository_id?: number; head_repository_id?: number } },
    run: { conclusion: string | null; path: string } | null,
  ) => boolean;
  pushChanges: (
    push: { before: string; after: string; head: string; forced: boolean },
    compare: { status?: string; merge_base_commit?: { sha?: string }; files?: { filename?: string; previous_filename?: string }[] } | null,
  ) => string[] | null;
  isPullRequestMerge: (line: string) => boolean;
  treeArtifact: (lane: 'full' | 'light', tree: string) => string;
  drillArtifact: (tree: string) => string;
}>;

const none = { full: false, light: false };
const pr = (changed: string[] | null, draft = false) => ({ event: 'pull_request', ref: 'refs/pull/1/merge', draft, changed, recorded: none, drillDone: false });
const main = (changed: string[] | null, recorded = none) => ({ event: 'push', ref: 'refs/heads/main', draft: false, changed, recorded, drillDone: false });

test('light paths: prose documents only; never code, runtime, packaging, publication or release inputs', async () => {
  const { isLightPath } = await lane;
  for (const f of ['docs/ci-budget.md', 'docs/adr/1080-ci-lanes.md', 'CLAUDE.md', 'README.md', 'publish/README.md', 'publish/overlay/docs/install.md', 'publish/overlay/README.md', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug.md']) {
    assert.equal(isLightPath(f), true, f);
  }
  for (const f of [
    'publish/manifest.json', // what the public snapshot publishes
    'publish/ledger.json', // the publication record
    'desktop/release-gates.json', // release attestations
    'publish/overlay/desktop/release-gates.json',
    'publish/overlay/src/docs-paths.test.ts', // code the public snapshot runs
    'publish/overlay/THIRD_PARTY_NOTICES.md',
    'publish/overlay/docs/THIRD_PARTY_NOTICES.md',
    '.github/ISSUE_TEMPLATE/config.yml',
    'THIRD_PARTY_NOTICES.md', // carried in the desktop payload
    'desktop/icon/quantum-sphinx-mark.source.md', // read by the icon build
    'src/web/public/vendor/README.md', // pinned by hash
    'docs/qa/fixture.json',
    'src/index.ts',
    'prisma/schema.prisma',
    'package.json',
    'package-lock.json',
    '.github/workflows/test.yml',
    'scripts/ci-lane.mjs',
    'desktop/package.json',
    'third-party/windows/record.json',
  ]) {
    assert.equal(isLightPath(f), false, f);
  }
});

test('a pull request: light only when every file is light; anything else, or an unreadable list, is full', async () => {
  const { laneFor } = await lane;
  assert.equal(laneFor(pr(['docs/a.md', 'CLAUDE.md'])).lane, 'light');
  assert.equal(laneFor(pr(['docs/a.md', 'src/x.ts'])).lane, 'full');
  assert.equal(laneFor(pr(['THIRD_PARTY_NOTICES.md'])).lane, 'full');
  assert.equal(laneFor(pr([])).lane, 'full');
  assert.equal(laneFor(pr(null)).lane, 'full');
  assert.equal(laneFor(pr(['src/x.ts'], true)).lane, 'draft');
});

test('a pull request never reuses an earlier result, however it is recorded', async () => {
  const { laneFor } = await lane;
  assert.equal(laneFor({ ...pr(['src/x.ts']), recorded: { full: true, light: true } }).lane, 'full');
});

test('main reuses a tree only when the same tree passed, and a light record only for a light change', async () => {
  const { laneFor } = await lane;
  assert.equal(laneFor(main(['src/x.ts'], { full: true, light: false })).lane, 'reused');
  assert.equal(laneFor(main(['src/x.ts'], { full: false, light: true })).lane, 'full');
  assert.equal(laneFor(main(['docs/a.md'], { full: false, light: true })).lane, 'reused');
  assert.equal(laneFor(main(['src/x.ts'])).lane, 'full');
  assert.equal(laneFor(main(['docs/a.md'])).lane, 'light');
  assert.equal(laneFor(main(null)).lane, 'full');
});

test('tags, manual runs, other branches and unknown events are always full; the nightly run is full until its tree has the drill', async () => {
  const { laneFor } = await lane;
  const base = { draft: false, changed: ['docs/a.md'], recorded: { full: true, light: true }, drillDone: false };
  assert.equal(laneFor({ ...base, event: 'push', ref: 'refs/tags/v2.64.1' }).lane, 'full');
  assert.equal(laneFor({ ...base, event: 'push', ref: 'refs/heads/other' }).lane, 'full');
  assert.equal(laneFor({ ...base, event: 'workflow_dispatch', ref: 'refs/heads/main' }).lane, 'full');
  assert.equal(laneFor({ ...base, event: 'merge_group', ref: 'refs/heads/main' }).lane, 'full');
  assert.equal(laneFor({ ...base, event: 'schedule', ref: 'refs/heads/main' }).lane, 'full');
  assert.equal(laneFor({ ...base, event: 'schedule', ref: 'refs/heads/main', drillDone: true }).lane, 'reused');
});

test('a record proves a tree only from a green run of this workflow on a branch of this repository', async () => {
  const { provesTree } = await lane;
  const own = { expired: false, workflow_run: { repository_id: 7, head_repository_id: 7 } };
  const green = { conclusion: 'success', path: '.github/workflows/test.yml' };
  assert.equal(provesTree(own, green), true);
  assert.equal(provesTree({ ...own, expired: true }, green), false);
  assert.equal(provesTree({ expired: false, workflow_run: { repository_id: 7, head_repository_id: 9 } }, green), false, 'a fork');
  assert.equal(provesTree({ expired: false }, green), false);
  assert.equal(provesTree(own, { ...green, conclusion: 'failure' }), false);
  assert.equal(provesTree(own, { ...green, conclusion: null }), false, 'still running');
  assert.equal(provesTree(own, { ...green, path: '.github/workflows/windows.yml' }), false);
  assert.equal(provesTree(own, null), false);
});

const sha = (c: string) => c.repeat(40);

test('a push to main is read whole: every commit, both sides of a rename, deletions; anything unsure is unreadable', async () => {
  const { pushChanges } = await lane;
  const push = { before: sha('a'), after: sha('b'), head: sha('b'), forced: false };
  const ahead = (files: { filename?: string; previous_filename?: string }[]) => ({ status: 'ahead', merge_base_commit: { sha: sha('a') }, files });
  assert.deepEqual(pushChanges(push, ahead([{ filename: 'docs/a.md' }, { filename: 'src/x.ts' }])), ['docs/a.md', 'src/x.ts'], 'two commits, both read');
  assert.deepEqual(pushChanges(push, ahead([{ filename: 'docs/x.md', previous_filename: 'src/x.ts' }])), ['docs/x.md', 'src/x.ts'], 'a rename lists its old path');
  assert.deepEqual(pushChanges(push, ahead([{ filename: 'src/gone.ts' }])), ['src/gone.ts'], 'a deletion');
  assert.equal(pushChanges({ ...push, forced: true }, ahead([{ filename: 'docs/a.md' }])), null, 'a forced push');
  assert.equal(pushChanges({ ...push, before: sha('0') }, ahead([{ filename: 'docs/a.md' }])), null, 'a new branch');
  assert.equal(pushChanges({ ...push, head: sha('c') }, ahead([{ filename: 'docs/a.md' }])), null, 'not the commit checked out');
  assert.equal(pushChanges(push, { ...ahead([{ filename: 'docs/a.md' }]), status: 'diverged' }), null, 'before is not an ancestor');
  assert.equal(pushChanges(push, { ...ahead([{ filename: 'docs/a.md' }]), merge_base_commit: { sha: sha('c') } }), null);
  assert.equal(pushChanges(push, ahead(Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })))), null, 'a list the API may have cut');
  assert.equal(pushChanges(push, ahead([])), null);
  assert.equal(pushChanges(push, ahead([{ filename: '' }])), null);
  assert.equal(pushChanges(push, null), null, 'no answer');
});

test('a pull request diff is read only off the merge commit with two parents', async () => {
  const { isPullRequestMerge } = await lane;
  assert.equal(isPullRequestMerge(`${sha('a')} ${sha('b')} ${sha('c')}\n`), true);
  assert.equal(isPullRequestMerge(`${sha('a')} ${sha('b')}`), false, 'a single-parent commit: HEAD^1 is not the base');
  assert.equal(isPullRequestMerge(`${sha('a')} ${sha('b')} ${sha('c')} ${sha('d')}`), false);
  assert.equal(isPullRequestMerge(''), false);
});

test('artifact names carry the lane and the whole tree id', async () => {
  const { treeArtifact, drillArtifact } = await lane;
  const tree = 'a'.repeat(40);
  assert.equal(treeArtifact('full', tree), `ci-tree-full-${tree}`);
  assert.equal(drillArtifact(tree), `ci-drill-${tree}`);
});

// The workflow wiring the lane relies on: read as text, so a later edit that
// drops a guard fails here, not on a merged PR.
test('test.yml: the lane skips steps, never a required job, and a failed lane job runs everything', () => {
  const yml = readFileSync('.github/workflows/test.yml', 'utf8');
  assert.match(yml, /node scripts\/ci-lane\.mjs/);
  assert.match(yml, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(yml, /CI_BEFORE: \$\{\{ github\.event\.before \}\}/);
  assert.match(yml, /CI_FORCED: \$\{\{ github\.event\.forced \}\}/);
  // A draft's required check fails, before any other step, so a skipped run never reads as passed.
  const testSteps = yml.slice(yml.indexOf('\n  test:\n'));
  const draftAt = testSteps.indexOf("if: needs.changes.outputs.lane == 'draft'\n        run: |");
  assert.ok(draftAt > 0 && draftAt < testSteps.indexOf('actions/checkout'), 'the draft step comes first');
  assert.match(testSteps.slice(draftAt, draftAt + 300), /exit 1/);
  // A matrix job skipped by its own `if` reports its name unexpanded, so the
  // required check never arrives: the job-level conditions name only the
  // manual scope, never the lane.
  for (const job of ['test', 'local-start']) {
    const at = yml.indexOf(`\n  ${job}:\n`);
    assert.ok(at >= 0, job);
    const head = yml.slice(at, yml.indexOf('steps:', at));
    assert.match(head, /needs: changes/, job);
    assert.match(head, /if: \$\{\{ !cancelled\(\) && /, job);
    assert.doesNotMatch(head.replace(/^\s*#.*$/gm, '').replace(/^\s+CI_\w+:.*$/gm, ''), /outputs\.lane/, `${job}: the lane decides steps, not the job`);
  }
  // The guards read "not draft / reused / light", so an empty lane (a failed
  // lane job, a manual run) runs every step.
  assert.match(yml, /CI_ANY: \$\{\{ needs\.changes\.outputs\.lane != 'draft' && needs\.changes\.outputs\.lane != 'reused' \}\}/);
  assert.match(yml, /CI_HEAVY: \$\{\{ needs\.changes\.outputs\.lane != 'draft' && needs\.changes\.outputs\.lane != 'reused' && needs\.changes\.outputs\.lane != 'light' \}\}/);
  assert.doesNotMatch(yml, /outputs\.lane == 'full'/, 'a guard that requires full would skip on a failed lane job');
  const heavy = yml.match(/if: env\.CI_HEAVY == 'true'/g) ?? [];
  assert.ok(heavy.length >= 15, `heavy steps guarded (${heavy.length})`);
  // Every database, build, smoke and drill step is heavy.
  for (const step of ['Database tests on a disposable cluster', 'Build', 'Route smoke', 'Restore drill', 'Approval drill', 'Source catalog drill', 'First-run drill, no AI', 'Discover drill', 'Migrate the service database', 'Migrations match the schema']) {
    assert.match(yml, new RegExp(`- name: ${step.replace(/[()]/g, '\\$&')}\n        if: env\.CI_HEAVY == 'true'`), step);
  }
  // The security gates and the unit suite run in every lane but draft and reused.
  for (const step of ['Audit production dependencies', 'Secret scan', 'Software bill of materials', 'Type check \\(tsc --noEmit\\)', 'Run tests \\(node --test via tsx\\)']) {
    assert.match(yml, new RegExp(`- name: ${step}\n        if: env\.CI_ANY == 'true'`), step);
  }
});

test.skip('windows-internal-smoke.yml: every file a Windows build reads still starts it (the workflow is not published)', () => {
  const yml = readFileSync('.github/workflows/windows-internal-smoke.yml', 'utf8');
  const paths = yml.slice(yml.indexOf('  pull_request:'), yml.indexOf('\npermissions:'));
  for (const p of ['desktop/**', 'src/desktop-shell/**', 'src/packaging/**', 'third-party/windows/**', 'src/sbom/win-*', 'src/scripts/desktop-build-win.ts']) {
    assert.ok(paths.includes(`- ${p}\n`), p);
  }
  assert.deepEqual(paths.match(/- '!.*'/g), ["- '!desktop/release-gates.json'"]);
});
