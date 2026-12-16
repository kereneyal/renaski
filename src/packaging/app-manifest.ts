/*
 * The package.json a packaged desktop app carries (ADR 1064, P1-4). Pure. It
 * is written from the checkout's own package.json, field by field, never
 * copied: the packaged copy has the name, the version, the licence, the
 * repository the update check asks (`release-source.ts`) and the production
 * dependencies — and no script, no devDependency, no install hook, nothing
 * that could run at an end user's machine.
 */

import { CLI_ROOTS } from './prisma-cli-prune';

export type BuildChannel = 'local-qa' | 'release';

/** The fields of the repository's package.json the app takes; anything else is left out. */
const COPIED_FIELDS = ['name', 'version', 'description', 'license', 'author', 'repository', 'dependencies', 'overrides'] as const;

/** Where the app starts: the Electron main process, compiled by `desktop/`. */
export const APP_MAIN = 'desktop/dist/desktop/src/main.js';

export function appPackageJson(source: Record<string, unknown>, channel: BuildChannel): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of COPIED_FIELDS) {
    if (source[field] === undefined) {
      if (field === 'overrides' || field === 'description' || field === 'author') continue;
      throw new Error(`package.json has no "${field}"`);
    }
    out[field] = source[field];
  }
  // The Prisma CLI is not in the payload (ADR 1069), so the app does not list it among its dependencies.
  out.dependencies = Object.fromEntries(Object.entries(out.dependencies as Record<string, string>).filter(([name]) => !CLI_ROOTS.includes(name)));
  out.main = APP_MAIN;
  // Read by the shell (desktop/src/main.ts): `local-qa` honours its QA-only overrides, `release` ignores them.
  out.renaskiDesktop = { channel };
  return out;
}

/** Where a packaged app keeps the package.json above (electron-builder's app folder). */
export const APP_PACKAGE_IN_APP = 'Contents/Resources/app/package.json';

/**
 * The channel a build writes: `release` for a release candidate (`desktop-build --release-candidate`, which every
 * `desktop:release` path that makes a distributable app passes), `local-qa` for every other local build. DR-RC1 was
 * built `local-qa` because the build wrote that value whatever it was asked; a release then honoured the QA-only overrides
 * and kept the developer tools (desktop-shell/policy.ts, desktop/src/main.ts).
 */
export function buildChannel(releaseCandidate: boolean): BuildChannel {
  return releaseCandidate ? 'release' : 'local-qa';
}

/**
 * Why a packaged app's package.json is not a release, or null when it is. Fails closed: the shell reads a missing or
 * unknown channel as a release, but a release candidate must say `release` itself, exactly, so a build that forgot to
 * write it, wrote `local-qa`, or wrote anything else is refused rather than passed by default.
 */
export function releaseChannelProblem(appPackage: unknown): string | null {
  if (typeof appPackage !== 'object' || appPackage === null) return 'the packaged package.json cannot be read';
  const desktop = (appPackage as { renaskiDesktop?: unknown }).renaskiDesktop;
  if (typeof desktop !== 'object' || desktop === null) return 'the packaged package.json names no channel (renaskiDesktop.channel)';
  const channel = (desktop as { channel?: unknown }).channel;
  if (channel !== 'release') return `the packaged app is built for the ${typeof channel === 'string' ? `"${channel}"` : 'unnamed'} channel, not "release"`;
  return null;
}

/** The fields a packaged package.json may hold, for the test. */
export const APP_PACKAGE_FIELDS: readonly string[] = [...COPIED_FIELDS, 'main', 'renaskiDesktop'];
