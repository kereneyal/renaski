/*
 * The npm the desktop build installs the payload with (pure). Which packages `npm ci --omit=dev` keeps depends on
 * npm's version (npm 10 honours a lockfile's `dev: true` on an optional child of a production package, npm 11 does
 * not), so the payload is only reproducible with one npm: the repository names it in `package.json`'s
 * `packageManager` field, exactly, and `desktop:build` refuses to install with any other.
 */

/** `npm@<major>.<minor>.<patch>`, optionally followed by Corepack's `+<algorithm>.<hash>`; no range, no tag. */
const NPM_PIN = /^npm@(\d+\.\d+\.\d+)(?:\+[a-z0-9]+\.[0-9a-f]+)?$/;

/** The exact npm version `package.json`'s `packageManager` pins, or null when it pins none (or not npm, or not exactly). */
export function npmPinOf(packageJson: { packageManager?: unknown }): string | null {
  const field = packageJson.packageManager;
  if (typeof field !== 'string') return null;
  return NPM_PIN.exec(field.trim())?.[1] ?? null;
}

/** Why the build may not install with this npm, or null when `actual` (what `npm --version` printed) is the pinned one. */
export function npmPinProblem(pinned: string | null, actual: string): string | null {
  if (!pinned) return 'package.json pins no exact npm version (packageManager "npm@<x.y.z>"): the payload would depend on whichever npm is installed';
  const version = actual.trim();
  if (version !== pinned) return `npm ${version || '(unknown)'} is not the pinned npm ${pinned}: install npm@${pinned} (or the Node that ships it) and run the build again`;
  return null;
}
