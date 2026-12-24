import { APP_VERSION } from '../app-version';
import { readBuildInfo, RUNNING_BUILD } from '../build-info';
import { getSettings } from '../settings';
import { CHANNEL } from '../update-check';
import { readCheckout } from '../update-git';
import { readUpdateState, sidebarFlag, updateStatus } from '../update-status';

/*
 * What the sidebar's version line says (TASKS N9, About & Updates): the
 * version, a development build's short commit, and a flag when an update is
 * out or the build waits for a rebuild or a restart. It reads only what is
 * stored and local — the last check's answer, the build file, the checkout's
 * HEAD — never the network, and lives an hour: a stale flag for an hour costs
 * nothing, a read on every page would.
 */
const TTL_MS = 60 * 60 * 1000;

interface Notice {
  flag: 'update' | 'action' | null;
  latest: string | null;
  at: number;
}

let cached: Notice | null = null;

export async function ensureUpdateNotice(now = Date.now()): Promise<void> {
  if (cached && now - cached.at < TTL_MS) return;
  const settings = await getSettings();
  const state = readUpdateState(settings.updateState);
  const source = CHANNEL === 'development' ? await readCheckout().catch(() => null) : null;
  const status = updateStatus({
    channel: CHANNEL,
    running: RUNNING_BUILD,
    built: readBuildInfo(),
    source,
    appVersion: APP_VERSION,
    migrations: null,
    state,
    now: new Date(now),
  });
  cached = { flag: sidebarFlag(status), latest: state.last?.channel === 'stable' ? state.last.latest : null, at: now };
}

/** The sidebar's flag; sync, for the layout. */
export function versionFlag(): 'update' | 'action' | null {
  return cached?.flag ?? null;
}

/** The newer release a stable install could install, for the flag's words. */
export function newerRelease(): string | null {
  return cached?.flag === 'update' ? cached.latest : null;
}

/** A check just looked, or a setting changed: read it again on the next request. */
export function forgetUpdateNotice(): void {
  cached = null;
}
