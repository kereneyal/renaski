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
