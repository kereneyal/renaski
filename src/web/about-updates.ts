import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { APP_VERSION } from '../app-version';
import { readBuildInfo, RUNNING_BUILD, type BuildInfo } from '../build-info';
import type { UpgradeState } from '../local/upgrade-guard';
import { readMigrationState } from '../migration-status';
import { desktopMode } from '../local/desktop-mode';
import { releasesPageUrl, updatesByInstaller } from '../release-source';
import { getSettings } from '../settings';
import { CHANNEL, INSTALL_KIND } from '../update-check';
import { readCheckout } from '../update-git';
import { readUpdateState, updateStatus, type Channel, type InstallKind, type SourceCheckout, type Status, type UpdateState } from '../update-status';

/*
 * Everything Settings → About & Updates shows, read on the page's own render:
 * local reads only — the build files, the checkout's HEAD and status, the
 * migration ledger, the last stored check. Opening the page asks no remote
 * anything; only "Check for updates" and the automatic check do.
 * No path, address or credential goes into it: a remote is `owner/repo`.
 */

export interface AboutView {
  version: string;
  running: BuildInfo;
  built: BuildInfo;
  kind: InstallKind;
  channel: Channel;
  platform: string;
  arch: string;
  migrations: UpgradeState | null;
  state: UpdateState;
  status: Status;
  source: SourceCheckout | null;
  autoEnabled: boolean;
  /** Updated by running a new installer (release-source.ts:updatesByInstaller), not from source. */
  installed: boolean;
  /** Where a published release is read, for a stable install: the public repository's releases page. */
  releasesPage: string | null;
}

function releasesPage(): string | null {
  try {
    return releasesPageUrl((JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { repository?: unknown }).repository);
  } catch {
    return null;
  }
}

export async function loadAbout(now = new Date()): Promise<AboutView> {
  const settings = await getSettings();
  const state = readUpdateState(settings.updateState);
  const built = readBuildInfo();
  const [source, migrations] = await Promise.all([CHANNEL === 'development' ? readCheckout().catch(() => null) : Promise.resolve(null), readMigrationState()]);
  return {
    version: APP_VERSION,
    running: RUNNING_BUILD,
    built,
    kind: INSTALL_KIND,
    channel: CHANNEL,
    platform: process.platform,
    arch: process.arch,
    migrations,
    state,
    status: updateStatus({ channel: CHANNEL, running: RUNNING_BUILD, built, source, appVersion: APP_VERSION, migrations, state, now }),
    source,
    autoEnabled: settings.updateCheck,
    installed: updatesByInstaller(process.platform, desktopMode(process.env)),
    releasesPage: CHANNEL === 'stable' ? releasesPage() : null,
  };
}
