import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './app-root';
import type { SourceCheckout } from './update-status';

/*
 * The development checkout read with git (the About & Updates screen). Every
 * command is one of the fixed argument lists below, run without a shell; a
 * commit is checked against its 40-hex shape before it is passed on, and
 * nothing a person typed ever reaches git. Read-only: no fetch, no pull, no
 * checkout — `ls-remote` asks the remote for its main branch and writes
 * nothing, and `status` runs without optional locks, so not even the index
 * is refreshed. The remote is the checkout's own `origin`, with the access
 * git already has; no credential is asked for or stored here.
 */

const GIT_TIMEOUT_MS = 10_000;
const REMOTE_TIMEOUT_MS = 15_000;
const SHA = /^[0-9a-f]{40}$/;

/** A git checkout at the install's own root (a worktree's `.git` is a file; both count). */
export const GIT_CHECKOUT = existsSync(path.join(APP_ROOT, '.git'));

function git(args: readonly string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd: APP_ROOT,
        timeout,
        maxBuffer: 1024 * 1024,
        // Never a prompt for a password: a remote that wants one fails, and the page says so.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never' },
      },
      (err, stdout, stderr) => (err ? reject(new GitError(String(stderr || err.message))) : resolve(String(stdout))),
    );
  });
}

export class GitError extends Error {
  /** No network, or the remote's host did not answer: offline rather than broken. */
  get offline(): boolean {
    return /could not resolve host|unable to access|network is unreachable|timed out|connection refused|failed to connect|operation timed out|killed/i.test(this.message);
  }
}

function packageVersion(): string | null {
  try {
    const v = (JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** HEAD, uncommitted changes to tracked files, and package.json's version: local reads, no network. */
export async function readCheckout(): Promise<SourceCheckout | null> {
  if (!GIT_CHECKOUT) return null;
  const head = (await git(['rev-parse', 'HEAD']).catch(() => '')).trim();
  const status = await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no']).catch(() => null);
  return { head: SHA.test(head) ? head : null, dirty: status === null ? null : status.trim().length > 0, version: packageVersion() };
}

/** The `origin` remote's address, for its `owner/repo` only. */
export async function originUrl(): Promise<string | null> {
  const url = (await git(['remote', 'get-url', 'origin']).catch(() => '')).trim();
  return url || null;
}

/** `origin`'s main branch, asked of the remote itself. Throws a GitError. */
export function lsRemoteMain(): Promise<string> {
  return git(['ls-remote', 'origin', 'refs/heads/main'], REMOTE_TIMEOUT_MS);
}

/** Whether this checkout already holds the commit (counting needs it here). */
export async function hasCommit(sha: string): Promise<boolean> {
  if (!SHA.test(sha)) return false;
  return git(['cat-file', '-e', `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
}

/** `HEAD...<sha>` counted both ways. */
export function leftRight(sha: string): Promise<string> {
  if (!SHA.test(sha)) return Promise.reject(new GitError('not a commit'));
  return git(['rev-list', '--left-right', '--count', `HEAD...${sha}`]);
}

/** The merged changes from HEAD up to <sha>, newest first, first parent only. */
export function changesTo(sha: string, max: number): Promise<string> {
  if (!SHA.test(sha)) return Promise.reject(new GitError('not a commit'));
  return git(['log', '--first-parent', `--max-count=${max}`, '--format=%s%x1f%b%x1e', `HEAD..${sha}`]);
}
