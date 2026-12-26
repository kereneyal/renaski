cask "renaski" do
  arch arm: "arm64", intel: "x64"

  version "2.63.12"
  sha256 arm:   "58ef6cae8d91ea7ef2e675646c4727edea26d20d6f1c22198fb165499f3a8fa2",
         intel: "c98dd59e632b836b53cb6f219a46bc090962de00a5a87f3ac0a81b70f85db26a"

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

  # Normal `brew uninstall --cask renaski` removes only the .app bundle and
  # preserves all local data in ~/Library/Application Support/Renaski Desktop.
  # Only `--zap` deletes desktop app data (legacy `npm start` data in
  # ~/Library/Application Support/Renaski is never touched).
  zap trash: [
    "~/Library/Application Support/Renaski Desktop",
    "~/Library/Caches/io.github.kereneyal.renaski",
    "~/Library/Preferences/io.github.kereneyal.renaski.plist",
    "~/Library/Saved Application State/io.github.kereneyal.renaski.savedState",
  ]
end
