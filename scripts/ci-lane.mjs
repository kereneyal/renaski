// Which CI lane a run takes (ADR 1080). Pure decision + a small I/O shell.
//
// The `changes` job of .github/workflows/test.yml runs this with the runner's
// own Node, before `npm ci`, so it imports nothing outside Node. Its tests are
// src/ci-lane.test.ts (through `import()`, as for src/web/public/*.mjs).
//
// Lanes:
//   full    every job and step the workflow has (the default, and every fallback)
//   light   only prose documents changed: the install, the security gates, the
//           type check and the whole unit suite run; the database suites, the
//           build, the route smoke, the drills and `npm start` are skipped
//   draft   a draft pull request: its required check fails on purpose until it
//           is marked ready
//   reused  a push to main (or the nightly run) whose exact source tree a green
//           run of this workflow already validated, in this repository
//
// Fails safe: an unknown event, a tag, a change list that cannot be read, a file
// no rule names, or any error while asking the API is `full`.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Files that no runtime, database, build, packaging, publication or release
 * step reads: prose only. Each is still read by the unit suite where a test
 * reads it. Not light, on purpose: the publication rules and records
 * (publish/manifest.json, publish/ledger.json), the release attestations
 * (desktop/release-gates.json and its public overlay), the overlay's code and
 * tests, and the notices file a desktop payload carries.
 */
const LIGHT = [
  /^docs\/.+\.md$/,
  // A top-level document, except the notices file the desktop payload carries (src/packaging/allowlist.ts).
  /^(?!THIRD_PARTY_NOTICES\.md$)[A-Za-z0-9_.-]+\.md$/,
  /^publish\/README\.md$/,
  // The public snapshot's documents, but never its notices file.
  /^publish\/overlay\/(?!(?:.*\/)?THIRD_PARTY_NOTICES\.md$).+\.md$/,
  /^\.github\/(?:PULL_REQUEST_TEMPLATE\.md|ISSUE_TEMPLATE\/.+\.md)$/,
];

/** The most files the compare API lists; a change of this many or more is read as unreadable. */
const COMPARE_FILE_LIMIT = 300;

const ZERO = /^0{40}$/;

const TREE = /^[0-9a-f]{40}$/;

/** @param {string} file */
export const isLightPath = (file) => LIGHT.some((re) => re.test(file));

/** Artifact names a green run leaves for its tree. */
export const treeArtifact = (/** @type {'full'|'light'} */ lane, /** @type {string} */ tree) => `ci-tree-${lane}-${tree}`;
export const drillArtifact = (/** @type {string} */ tree) => `ci-drill-${tree}`;

/**
 * The files a push to main changed, from the compare API's answer for
 * `before...after`: both sides of a rename, every deletion. Null (so: full)
 * when the push cannot be read whole: a new branch or a forced push, a base
 * that is not an ancestor, a list the API may have cut, a head that is not the
 * one checked out.
 * @param {{ before: string, after: string, head: string, forced: boolean }} push
 * @param {{ status?: string, merge_base_commit?: { sha?: string }, files?: { filename?: string, previous_filename?: string }[] } | null} compare
 * @returns {string[] | null}
 */
export function pushChanges(push, compare) {
  const { before, after, head, forced } = push;
  if (forced || !TREE.test(before) || ZERO.test(before) || !TREE.test(after) || after !== head) return null;
  if (!compare || compare.status !== 'ahead' || compare.merge_base_commit?.sha !== before) return null;
  const files = compare.files;
  if (!Array.isArray(files) || files.length === 0 || files.length >= COMPARE_FILE_LIMIT) return null;
  const out = new Set();
  for (const f of files) {
    if (typeof f.filename !== 'string' || f.filename === '') return null;
    out.add(f.filename);
    if (typeof f.previous_filename === 'string' && f.previous_filename !== '') out.add(f.previous_filename);
  }
  return [...out];
}

/**
 * Whether `git rev-list --parents -n 1 HEAD` shows the merge commit a pull
 * request run checks out (its own id and exactly two parents): only then is
 * HEAD^1 the base and HEAD^1..HEAD the whole change.
 * @param {string} line
 */
export const isPullRequestMerge = (line) => {
  const ids = line.trim().split(/\s+/);
  return ids.length === 3 && ids.every((id) => TREE.test(id));
};

/**
 * @param {{
 *   event: string, ref: string, draft: boolean,
 *   changed: string[] | null,
 *   recorded: { full: boolean, light: boolean },
 *   drillDone: boolean,
 * }} facts
 * @returns {{ lane: 'full'|'light'|'draft'|'reused', reason: string }}
 */
export function laneFor(facts) {
  const { event, ref, draft, changed, recorded, drillDone } = facts;
  if (event === 'pull_request') {
    if (draft) return { lane: 'draft', reason: 'draft pull request: CI runs when it is marked ready' };
  } else if (event === 'schedule') {
    return drillDone
      ? { lane: 'reused', reason: 'nightly: this main tree already passed a run with the migration drill' }
      : { lane: 'full', reason: 'nightly: full run with the migration drill' };
  } else if (!(event === 'push' && ref === 'refs/heads/main')) {
    return { lane: 'full', reason: `${event} ${ref}: always full` };
  }
  const light = Array.isArray(changed) && changed.length > 0 && changed.every(isLightPath);
  const lane = light ? 'light' : 'full';
  if (event === 'push') {
    if (recorded.full) return { lane: 'reused', reason: 'main: this exact tree passed a full run of this workflow' };
    if (light && recorded.light) return { lane: 'reused', reason: 'main: this exact tree passed a light run, and the change is light' };
  }
  if (!Array.isArray(changed) || changed.length === 0) return { lane: 'full', reason: 'the changed files could not be read: full' };
  if (light) return { lane, reason: `light: ${changed.length} file(s), none read at run time` };
  const first = changed.find((f) => !isLightPath(f));
  return { lane, reason: `full: ${first}${changed.length > 1 ? ` and ${changed.length - 1} more` : ''}` };
}

/**
 * Whether an artifact proves its tree: unexpired, made in this repository by a
 * branch of this repository (never a fork), by a run of this workflow that ended
 * green.
 * @param {{ expired: boolean, workflow_run?: { repository_id?: number, head_repository_id?: number } }} artifact
 * @param {{ conclusion: string | null, path: string } | null} run
 */
export function provesTree(artifact, run) {
  const wr = artifact.workflow_run ?? {};
  return (
    !artifact.expired &&
    typeof wr.repository_id === 'number' &&
    wr.repository_id === wr.head_repository_id &&
    run !== null &&
    run.conclusion === 'success' &&
    run.path.startsWith('.github/workflows/test.yml')
  );
}

// ---- I/O: only when run as a script --------------------------------------

const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function recordedTree(/** @type {string} */ repo, /** @type {string} */ name) {
  const list = JSON.parse(sh('gh', ['api', `repos/${repo}/actions/artifacts?name=${name}&per_page=20`]));
  for (const artifact of list.artifacts ?? []) {
    const id = artifact.workflow_run?.id;
    if (!id) continue;
    const run = JSON.parse(sh('gh', ['api', `repos/${repo}/actions/runs/${id}`, '--jq', '{conclusion, path}']));
    if (provesTree(artifact, run)) return true;
  }
  return false;
}

function main() {
  const env = process.env;
  const event = env.CI_EVENT ?? '';
  const ref = env.CI_REF ?? '';
  const repo = env.GITHUB_REPOSITORY ?? '';
  let tree = '';
  /** @type {string[] | null} */
  let changed = null;
  try {
    tree = sh('git', ['rev-parse', 'HEAD^{tree}']);
  } catch {
    tree = '';
  }
  if (event === 'pull_request') {
    try {
      // --no-renames: a rename lists both its old and its new path, so moving a
      // source file under docs/ is never read as a document change.
      if (isPullRequestMerge(sh('git', ['rev-list', '--parents', '-n', '1', 'HEAD']))) {
        changed = sh('git', ['diff', '--no-renames', '--name-only', 'HEAD^1', 'HEAD']).split('\n').map((l) => l.trim()).filter(Boolean);
      }
    } catch {
      changed = null;
    }
  } else if (event === 'push' && ref === 'refs/heads/main') {
    // Every commit the push brought, read from before...after, never HEAD^1 alone.
    try {
      const before = env.CI_BEFORE ?? '';
      const after = env.CI_AFTER ?? '';
      const head = sh('git', ['rev-parse', 'HEAD']);
      const push = { before, after, head, forced: env.CI_FORCED === 'true' };
      const compare = TREE.test(before) && !ZERO.test(before) && TREE.test(after)
        ? JSON.parse(sh('gh', ['api', `repos/${repo}/compare/${before}...${after}`, '--jq', '{status, merge_base_commit: {sha: .merge_base_commit.sha}, files: [.files[] | {filename, previous_filename}]}']))
        : null;
      changed = pushChanges(push, compare);
    } catch {
      changed = null;
    }
  }
  const recorded = { full: false, light: false };
  let drillDone = false;
  const asks = TREE.test(tree) && ((event === 'push' && ref === 'refs/heads/main') || event === 'schedule');
  if (asks) {
    try {
      if (event === 'push') {
        recorded.full = recordedTree(repo, treeArtifact('full', tree));
        if (!recorded.full) recorded.light = recordedTree(repo, treeArtifact('light', tree));
      } else {
        drillDone = recordedTree(repo, drillArtifact(tree));
      }
    } catch (err) {
      // An API that does not answer proves nothing: run in full.
      console.log(`could not read earlier runs (${err instanceof Error ? err.message.split('\n')[0] : 'error'}): full`);
    }
  }
  const { lane, reason } = laneFor({ event, ref, draft: env.CI_DRAFT === 'true', changed, recorded, drillDone });
  if (changed) console.log(changed.join('\n'));
  console.log(`lane=${lane} (${reason})`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `lane=${lane}\ntree=${TREE.test(tree) ? tree : ''}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `CI lane: **${lane}**. ${reason}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
