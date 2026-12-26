/**
 * Deterministic generators for terminal package manager manifests (Homebrew Cask
 * for macOS; WinGet YAML templates for future Windows releases).
 */

const SHA256_RE = /^[a-f0-9]{64}$/i;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

export interface HomebrewCaskInput {
  version: string;
  arm64Sha256: string;
  x64Sha256: string;
}

export interface WinGetInstallerInput {
  version: string;
  installerUrl: string;
  installerSha256: string;
}

/**
 * Parse a `SHA256SUMS` file and extract the `arm64` and `x64` macOS DMG hashes
 * for the given release version.
 */
export function parseMacDmgChecksums(
  sha256SumsText: string,
  version: string,
): { arm64Sha256: string; x64Sha256: string } {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  const armName = `Renaski-${version}-arm64.dmg`;
  const x64Name = `Renaski-${version}-x64.dmg`;
  let arm64Sha256 = '';
  let x64Sha256 = '';

  for (const line of sha256SumsText.split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (!m) continue;
    const hash = m[1]!.toLowerCase();
    const file = m[2]!.trim();
    if (file === armName) arm64Sha256 = hash;
    if (file === x64Name) x64Sha256 = hash;
  }

  if (!arm64Sha256 || !x64Sha256) {
    throw new Error(`Missing macOS DMG checksums for ${version} (arm64=${Boolean(arm64Sha256)}, x64=${Boolean(x64Sha256)})`);
  }
  return { arm64Sha256, x64Sha256 };
}

/** Render `packaging/homebrew/Casks/renaski.rb` deterministically for a release. */
export function renderHomebrewCask(input: HomebrewCaskInput): string {
  if (!SEMVER_RE.test(input.version)) {
    throw new Error(`Invalid release version: ${input.version}`);
  }
  if (!SHA256_RE.test(input.arm64Sha256) || !SHA256_RE.test(input.x64Sha256)) {
    throw new Error('Both arm64Sha256 and x64Sha256 must be 64-char hex SHA-256 digests');
  }
  return `cask "renaski" do
  arch arm: "arm64", intel: "x64"

  version "${input.version}"
  sha256 arm:   "${input.arm64Sha256.toLowerCase()}",
         intel: "${input.x64Sha256.toLowerCase()}"

  url "https://github.com/kereneyal/renaski/releases/download/v#{version}/Renaski-#{version}-#{arch}.dmg"
  name "Renaski"
  desc "Local-first job search console and application tracker"
  homepage "https://github.com/kereneyal/renaski"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: :monterey

  app "Renaski.app"

  # Normal \`brew uninstall --cask renaski\` removes only the .app bundle and
  # preserves all local data in ~/Library/Application Support/Renaski Desktop.
  # Only \`--zap\` deletes desktop app data (legacy \`npm start\` data in
  # ~/Library/Application Support/Renaski is never touched).
  zap trash: [
    "~/Library/Application Support/Renaski Desktop",
    "~/Library/Caches/io.github.kereneyal.renaski",
    "~/Library/Preferences/io.github.kereneyal.renaski.plist",
    "~/Library/Saved Application State/io.github.kereneyal.renaski.savedState",
  ]
end
`;
}

/**
 * Render a future WinGet installer manifest once a signed, accepted Windows
 * installer artifact is published. Refuses placeholder/invalid SHA-256 hashes.
 */
export function renderWinGetInstallerManifest(input: WinGetInstallerInput): string {
  if (!SEMVER_RE.test(input.version)) {
    throw new Error(`Invalid release version: ${input.version}`);
  }
  if (!SHA256_RE.test(input.installerSha256)) {
    throw new Error('installerSha256 must be a valid 64-char hex SHA-256 digest');
  }
  if (!input.installerUrl.startsWith('https://')) {
    throw new Error('installerUrl must use https://');
  }
  return `PackageIdentifier: kereneyal.Renaski
PackageVersion: ${input.version}
InstallerLocale: en-US
Platform:
  - Windows.Desktop
MinimumOSVersion: 10.0.17763.0
InstallerType: nullsoft
Scope: user
InstallModes:
  - silent
  - silentWithProgress
UpgradeBehavior: install
Dependencies:
  PackageDependencies:
    - PackageIdentifier: Microsoft.VCRedist.2015+.x64
Installers:
  - Architecture: x64
    InstallerUrl: ${input.installerUrl}
    InstallerSha256: ${input.installerSha256.toUpperCase()}
    ProductCode: io.github.kereneyal.renaski
ManifestType: installer
ManifestVersion: 1.6.0
`;
}
