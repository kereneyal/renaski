# Renaski Desktop — development shell

A development-only Electron window around the existing launcher (ADR 1064,
P1-3). Not packaged, not signed, not released.

```bash
npm run build            # at the repository root: the launcher, worker and dashboard
cd desktop && npm ci && npm start
```

- One instance: a second launch focuses the open window and quits.
- The launcher runs on Electron's own Node (`ELECTRON_RUN_AS_NODE=1`), in
  desktop mode, development profile, with an environment built key by key
  (`src/desktop-shell/policy.ts:launcherEnv`): no `.env`, no API key, no
  `DATABASE_URL` from the terminal it was started in.
- Data: `~/Library/Application Support/Renaski Desktop Dev`, Keychain service
  `Renaski-Desktop-Dev`. Electron's own files stay in its `shell/` folder.
  The legacy `Renaski` folder and Keychain service are never touched.
- The session token comes over IPC and is set as an HttpOnly,
  SameSite=Strict cookie for the dashboard's exact origin, in an in-memory
  session. The page's JavaScript never sees it.
- The window reaches the dashboard's origin only; https, http and mailto
  links open in your browser, anything else goes nowhere.
- While the launcher works, the window shows the start page
  (`src/desktop-shell/start-page.ts`): the Quantum Sphinx motion (1.6 s, CSS,
  no script, sound or video) the first time a profile starts, the still symbol
  and wordmark after that or under reduced motion. The launcher never waits
  for it; a dashboard that is up sooner waits until 1.8 s at most, once.
- Closing the window stops the launcher, the worker, the dashboard and
  Postgres. If the shell is killed, the launcher notices and stops them.

## QA only

These variables exist for test runs and are read by the shell alone:

| Variable | Effect |
| --- | --- |
| `RENASKI_DESKTOP_DATA_DIR` | An absolute folder named `Renaski Desktop Dev` to use instead |
| `RENASKI_DESKTOP_SECRET_STORE=file` | Keep keys in `secrets.json` in that folder instead of the Keychain |
| `RENASKI_DESKTOP_QA=1` | Record outside links instead of opening the browser |

`npm run drill` drives the real app with Playwright's Electron driver in
throwaway folders and checks the window, the cookie, what the page may reach,
a second launch, a dashboard restart, a normal quit and a killed shell.

## Local package (macOS, unsigned)

```bash
git switch --detach <commit>   # a clean, committed checkout
npm run desktop:build -- --source . --out ../renaski-build --arch arm64 --synthetic-terms "<invented words>"
```

Use your own privacy terms (see `npm run privacy:scan`) instead of
`--synthetic-terms` for anything that may leave this computer. The output
folder holds `Renaski.app`, the `.dmg`, the manifests and `SHA256SUMS`. The
build is ad-hoc signed: open it by right-click, Open; it is not notarized.
`RENASKI_DRILL_APP=<Renaski.app> node scripts/shell-drill.mjs` (here) runs the
packaged checks; add `RENASKI_DRILL_ARCH=x64` for an Intel build under Rosetta.

## Install, update and recovery QA

`scripts/install-qa.mjs` installs from the disk image into a made-up
Applications folder and runs the packaged app through installing, restarting,
updating, a downgrade, a failing update, a killed launcher, recovery and
uninstalling, all on invented data.
