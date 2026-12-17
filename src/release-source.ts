/*
 * Where the optional update check asks (ADR 1064, B9): the GitHub repository
 * this install's own package.json names, never one written into the code. An
 * upstream address once stood here, so a Renaski install asked another
 * project for "its" latest version. Pure.
 */

const GITHUB_REPO = /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

/**
 * The releases API address for a package.json `repository` field (a string or
 * `{ url }`), or null when it names no GitHub repository — then nothing is
 * asked at all.
 */
export function releasesApiUrl(repository: unknown): string | null {
  const url = typeof repository === 'string' ? repository : (repository as { url?: unknown } | null)?.url;
  if (typeof url !== 'string') return null;
  const match = GITHUB_REPO.exec(url.trim());
  return match ? `https://api.github.com/repos/${match[1]}/${match[2]}/releases/latest` : null;
}

/** The GitHub Releases page of the repository a package.json `repository` field names, or null when it names none. */
export function releasesPageUrl(repository: unknown): string | null {
  const url = typeof repository === 'string' ? repository : (repository as { url?: unknown } | null)?.url;
  if (typeof url !== 'string') return null;
  const match = GITHUB_REPO.exec(url.trim());
  return match ? `https://github.com/${match[1]}/${match[2]}/releases` : null;
}

const INSTALLERS: Readonly<Partial<Record<NodeJS.Platform, RegExp>>> = { darwin: /\.(?:dmg|pkg)$/i, win32: /\.(?:exe|msi)$/i };

/**
 * Whether a release concerns this system, by the installers it carries: one
 * with a Windows installer and no disk image is not an update for a Mac, nor
 * the other way round. A release with no installer is source, and is for everyone.
 */
export function releaseIsFor(platform: NodeJS.Platform, assets: readonly string[]): boolean {
  const own = INSTALLERS[platform];
  const any = Object.values(INSTALLERS).some((re) => assets.some((name) => re.test(name)));
  return !any || !own || assets.some((name) => own.test(name));
}

/**
 * The version a release announces to this install, or null. An installed
 * desktop app is updated by an installer, so a release that carries only
 * another system's installer is nothing to it. An install run from source is
 * updated from the tag, whatever installers the release also carries: every
 * release applies to it, as it always has.
 */
export function announcedVersion(release: { tag: string; assets: readonly string[] }, platform: NodeJS.Platform, desktop: boolean, isVersion: (tag: string) => boolean): string | null {
  if (desktop && !releaseIsFor(platform, release.assets)) return null;
  return isVersion(release.tag) ? release.tag.replace(/^v/, '') : null;
}

/**
 * Whether Settings tells the person to run a new installer rather than `git pull`.
 * The Windows desktop app alone: the macOS app keeps the wording it shipped with.
 */
export const updatesByInstaller = (platform: NodeJS.Platform, desktop: boolean): boolean => desktop && platform === 'win32';
