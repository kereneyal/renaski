import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { APP_ROOT } from './app-root';
import { fetchWithRetry, HttpError } from './http';
import { logger } from './logger';
import { getSettings, setLatestRelease, setUpdateState } from './settings';
import { desktopMode } from './local/desktop-mode';
import { announcedVersion, releasesApiUrl } from './release-source';
import { parseVersion } from './versions';
import { changesTo, GIT_CHECKOUT, GitError, hasCommit, leftRight, lsRemoteMain, originUrl, readCheckout } from './update-git';
import {
  CHANGES_MAX,
  channelOf,
  checkDue,
  installKind,
  manualThrottled,
  parseChanges,
  parseLeftRight,
  parseLsRemote,
  readUpdateState,
  remoteSlug,
  safeReleaseUrl,
  trimNotes,
  type Channel,
  type InstallKind,
  type StoredCheck,
} from './update-status';

/*
 * The update check (TASKS N9, the About & Updates screen). It never updates
 * anything: no pull, no build, no restart, no migration, no download. A
 * development checkout asks its own `origin` for main (update-git.ts); every
 * other install asks GitHub's releases API for the latest published release
 * of the repository its own package.json names (ADR 1064, B9) — `/latest`
 * leaves drafts and prereleases out, and a release that says it is one is
 * refused here too. Nothing about the person or their data is sent: the
 * request carries the User-Agent and nothing else. The answer is kept in
 * `AppSettings.updateState`, with when it was asked.
 */

/** Where this install runs from, decided once per process. */
export const INSTALL_KIND: InstallKind = installKind({
  desktop: desktopMode(process.env),
  gitCheckout: GIT_CHECKOUT,
  container: existsSync('/.dockerenv'),
});
export const CHANNEL: Channel = channelOf(INSTALL_KIND);

function ownRepository(): unknown {
  try {
    return (JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as { repository?: unknown }).repository;
  } catch {
    return null;
  }
}

const ReleaseSchema = z.object({
  tag_name: z.string(),
  html_url: z.string().optional(),
  body: z.string().nullable().optional(),
  draft: z.boolean().default(false),
  prerelease: z.boolean().default(false),
  assets: z.array(z.object({ name: z.string() })).default([]),
});

const offlineError = (err: unknown): boolean =>
  !(err instanceof HttpError) && /fetch failed|timed out|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|network/i.test(String((err as Error)?.message ?? err));

function emptyCheck(channel: Channel, now: Date): Omit<StoredCheck, 'outcome'> {
  return { channel, checkedAt: now.toISOString(), latest: null, releaseUrl: null, notes: null, remote: null, remoteCommit: null, baseCommit: null, behind: null, ahead: null, changes: [] };
}

async function checkRelease(now: Date): Promise<StoredCheck> {
  const url = releasesApiUrl(ownRepository());
  const repo = url ? (/repos\/([^/]+\/[^/]+)\/releases/.exec(url)?.[1] ?? null) : null;
  const base = { ...emptyCheck('stable', now), remote: repo };
  if (!url) {
    logger.warn('update-check: package.json names no GitHub repository; nothing asked');
    return { ...base, outcome: 'unconfigured' };
  }
  try {
    const resp = await fetchWithRetry(url, { init: { headers: { Accept: 'application/vnd.github+json' } } });
    const release = ReleaseSchema.safeParse(await resp.json());
    if (!release.success) return { ...base, outcome: 'failed' };
    const r = release.data;
    // An installed desktop app skips a release whose installers are all for another system; a source install never does.
    const tag =
      r.draft || r.prerelease
        ? null
        : announcedVersion({ tag: r.tag_name, assets: r.assets.map((a) => a.name) }, process.platform, desktopMode(process.env), (t) => parseVersion(t) !== null);
    await setLatestRelease(tag, now);
    return { ...base, outcome: 'ok', latest: tag, releaseUrl: tag ? safeReleaseUrl(r.html_url, repo) : null, notes: tag ? trimNotes(r.body) : null };
  } catch (err) {
    logger.warn({ err }, 'update-check: GitHub did not answer');
    // 404: the repository has published no release yet; that is an answer, with nothing in it.
    if (err instanceof HttpError && err.status === 404) return { ...base, outcome: 'ok' };
    return { ...base, outcome: offlineError(err) ? 'offline' : 'failed' };
  }
}

async function checkSource(now: Date): Promise<StoredCheck> {
  const checkout = await readCheckout();
  const base = { ...emptyCheck('development', now), remote: remoteSlug(await originUrl()), baseCommit: checkout?.head ?? null };
  let remoteCommit: string | null;
  try {
    remoteCommit = parseLsRemote(await lsRemoteMain());
  } catch (err) {
    const offline = err instanceof GitError && err.offline;
    logger.warn({ offline }, 'update-check: the development remote did not answer');
    return { ...base, outcome: offline ? 'offline' : 'failed' };
  }
  if (!remoteCommit) return { ...base, outcome: 'failed' };
  // Counting needs the remote's commit here: a checkout that has not fetched it says "newer", without a number.
  if (!checkout?.head || remoteCommit === checkout.head || !(await hasCommit(remoteCommit))) {
    return { ...base, outcome: 'ok', remoteCommit, behind: remoteCommit === checkout?.head ? 0 : null, ahead: remoteCommit === checkout?.head ? 0 : null };
  }
  const counts = parseLeftRight(await leftRight(remoteCommit).catch(() => ''));
  const changes = counts && counts.behind > 0 ? parseChanges(await changesTo(remoteCommit, CHANGES_MAX).catch(() => '')) : [];
  return { ...base, outcome: 'ok', remoteCommit, behind: counts?.behind ?? null, ahead: counts?.ahead ?? null, changes };
}

/** One check, whatever the switch says (a person pressed the button), kept with its time. */
async function runUpdateCheck(now = new Date()): Promise<StoredCheck> {
  const last = CHANNEL === 'development' ? await checkSource(now) : await checkRelease(now);
  const state = readUpdateState((await getSettings()).updateState);
  await setUpdateState({ ...state, last });
  logger.info({ channel: last.channel, outcome: last.outcome, latest: last.latest, behind: last.behind }, 'update-check: looked');
  return last;
}

/** The manual button: a second press within a minute answers with the check just made. */
export async function manualUpdateCheck(now = new Date()): Promise<{ check: StoredCheck; reused: boolean }> {
  const state = readUpdateState((await getSettings()).updateState);
  if (state.last && manualThrottled(state, now)) return { check: state.last, reused: true };
  return { check: await runUpdateCheck(now), reused: false };
}

/** The automatic check: only when it is switched on and its interval has passed. */
export async function autoUpdateCheck(now = new Date()): Promise<StoredCheck | null> {
  const settings = await getSettings();
  if (!checkDue(readUpdateState(settings.updateState), now, settings.updateCheck)) return null;
  return runUpdateCheck(now);
}
