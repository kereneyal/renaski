# Homebrew Tap Publication & Maintenance Guide (`kereneyal/homebrew-tap`)

> **Status:** Published at [`https://github.com/kereneyal/homebrew-tap`](https://github.com/kereneyal/homebrew-tap).
> Keep `Casks/renaski.rb` in that tap synchronized with [packaging/homebrew/Casks/renaski.rb](./Casks/renaski.rb) on each public macOS release.

---

## 1. Required Repository Structure

Create a public GitHub repository named **`kereneyal/homebrew-tap`** with:

```text
homebrew-tap/
├── Casks/
│   └── renaski.rb      # Copied from packaging/homebrew/Casks/renaski.rb
└── README.md           # Brief usage & data-preservation notice
```

---

## 2. Publication Steps (Owner Action)

1. Create the public repository `https://github.com/kereneyal/homebrew-tap` (e.g., `gh repo create kereneyal/homebrew-tap --public`).
2. Copy [Casks/renaski.rb](./Casks/renaski.rb) into `homebrew-tap/Casks/renaski.rb`.
3. Add a short `README.md` explaining:
   - Install: `brew install --cask kereneyal/tap/renaski`
   - Upgrade: `brew upgrade --cask renaski`
   - Uninstall (verified: removes `.app` only, preserves `~/Library/Application Support/Renaski Desktop`): `brew uninstall --cask renaski`
   - Full data removal (by cask config; not executed against user data): `brew uninstall --cask --zap renaski`
4. Commit and push to `main` of `kereneyal/homebrew-tap`.

---

## 3. Post-Publish Verification

Once `kereneyal/homebrew-tap` is live:

1. Run `brew tap kereneyal/tap && brew install --cask kereneyal/tap/renaski` (confirming remote fetch + Tap Trust prompt).
2. Run `brew audit --cask --online kereneyal/tap/renaski` on a macOS machine with matching Xcode Command Line Tools installed.
3. Launch `/Applications/Renaski.app` once to verify normal startup from the Homebrew-installed location.
