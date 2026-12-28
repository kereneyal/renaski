cask "renaski" do
  arch arm: "arm64", intel: "x64"

  version "2.64.0"
  sha256 arm:   "a48816a9cc741358bf28fc20958e7fef1643397f8b046f3af7b55bb5fad65ea0",
         intel: "70f686846eedbc43fda7bda7a23d1dc55d4c7eb45d07efbed8859d27b0b7e856"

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
