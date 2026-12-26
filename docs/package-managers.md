# Terminal Package Manager Distribution

> **Status:**
> - **macOS (Homebrew):** **Available** via [`kereneyal/homebrew-tap`](https://github.com/kereneyal/homebrew-tap).
> - **Windows (WinGet):** **In preparation / blocked** — not published live yet.
>
> Standard downloads remain at [GitHub Releases](https://github.com/kereneyal/renaski/releases) and source installs follow [install.md](install.md).

---

## macOS — Homebrew Cask (Available)

macOS distribution uses the owner-maintained Homebrew Tap ([`kereneyal/homebrew-tap`](https://github.com/kereneyal/homebrew-tap)) backed by [packaging/homebrew/Casks/renaski.rb](../packaging/homebrew/Casks/renaski.rb).

- **Architectures:** Apple Silicon (`arm64`) and Intel (`x64`), verified against the signed and Apple-notarized DMGs in `v2.63.12`.
- **Minimum macOS:** macOS 12 Monterey (`depends_on macos: :monterey`).
- **Auto-updates:** Disabled in the desktop app (`publish: null`); upgrades use `brew upgrade`.

### Commands (Verified via `kereneyal/homebrew-tap`)

- **Install:**
  ```bash
  brew install --cask kereneyal/tap/renaski
  ```
  *Note:* Modern Homebrew prompts once to trust a third-party tap before loading the cask.
- **Upgrade:**
  ```bash
  brew upgrade --cask renaski
  ```
- **Uninstall (preserves your data — verified in isolated test):**
  ```bash
  brew uninstall --cask renaski
  ```
  All local data in `~/Library/Application Support/Renaski Desktop` and Keychain entries (`Renaski-Desktop`) remain intact.
- **Full removal (`--zap`, deletes desktop data — verified by configuration inspection only, not executed):**
  ```bash
  brew uninstall --cask --zap renaski
  ```
  Configured via `zap trash:` to remove `~/Library/Application Support/Renaski Desktop`, caches, preferences, and saved state. Source-checkout data in `~/Library/Application Support/Renaski` and macOS Keychain items (`Renaski-Desktop`) are not listed in `zap`.

### Troubleshooting

- **Fallback download:** Download `Renaski-<version>-arm64.dmg` or `Renaski-<version>-x64.dmg` directly from [GitHub Releases](https://github.com/kereneyal/renaski/releases).
- **Release maintenance:** Update `packaging/homebrew/Casks/renaski.rb` using `parseMacDmgChecksums` + `renderHomebrewCask` in `src/packaging/package-manifests.ts` whenever a new public macOS release is published.

---

## Windows — WinGet (In Preparation / Blocked)

WinGet manifest templates live in [packaging/winget/templates/](../packaging/winget/templates/), targeting `PackageIdentifier: kereneyal.Renaski` (`InstallerType: nullsoft`, `Scope: user`, `Architecture: x64`, `Dependencies.PackageDependencies: Microsoft.VCRedist.2015+.x64`).

**WinGet is NOT available yet.** The following blockers must be resolved before submitting to `microsoft/winget-pkgs`:

1. No Windows installer is published on [GitHub Releases](https://github.com/kereneyal/renaski/releases) (`v2.63.12` ships macOS DMGs only).
2. Windows signing and final clean-machine acceptance remain pending. Internal test installers are not public releases.
3. Silent installation (`/S`) intentionally exits with code `3` when Microsoft Visual C++ Runtime (x64) is absent; the `Microsoft.VCRedist.2015+.x64` WinGet dependency flow has not yet been tested end-to-end on Windows 11 x64.
