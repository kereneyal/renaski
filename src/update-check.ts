import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { APP_ROOT } from './app-root';
import { fetchWithRetry } from './http';
import { logger } from './logger';
import { getSettings, setLatestRelease } from './settings';
import { desktopMode } from './local/desktop-mode';
import { announcedVersion, releasesApiUrl } from './release-source';
import { parseVersion } from './versions';

/*
 * The optional update check (TASKS N9): one request to GitHub's releases API,
 * weekly from the cleanup job and once when the user turns it on. Off by
 * default — it is the one request Renaski makes about itself, and a
 * local-first tool asks before it does that. It never updates anything: an
 * update is the person's own step (a new installer, or `git pull` from source).
 */

/** This install's own repository, from its package.json (ADR 1064, B9); null asks nothing. */
function releasesUrl(): string | null {
  try {
    return releasesApiUrl((JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as { repository?: unknown }).repository);
  } catch {
    return null;
  }
}

const ReleaseSchema = z.object({ tag_name: z.string(), assets: z.array(z.object({ name: z.string() })).default([]) });

/** Looks when the switch is on; returns the release it saw, or null (off, unreadable, offline). */
export async function checkForUpdate(now = new Date()): Promise<string | null> {
  if (!(await getSettings()).updateCheck) return null;
  const url = releasesUrl();
  if (!url) {
    logger.warn('update-check: package.json names no GitHub repository; nothing asked');
    return null;
  }
  try {
    const resp = await fetchWithRetry(url, { init: { headers: { Accept: 'application/vnd.github+json' } } });
    const release = ReleaseSchema.safeParse(await resp.json());
    // An installed desktop app skips a release whose installers are all for another system; a source install never does.
    const tag = release.success
      ? announcedVersion({ tag: release.data.tag_name, assets: release.data.assets.map((a) => a.name) }, process.platform, desktopMode(process.env), (t) => parseVersion(t) !== null)
      : null;
    await setLatestRelease(tag, now);
    logger.info({ latest: tag }, 'update-check: looked');
    return tag;
  } catch (err) {
    logger.warn({ err }, 'update-check: GitHub did not answer');
    return null;
  }
}
