# Windows 11 x64 clean-machine check (internal test build)

This checklist is for a person who runs the internal test installer on a clean Windows 11 x64
machine or VM. It is not a release. Nothing here signs, publishes or distributes anything.

Reference build: artifact `renaski-internal-test-only-win-x64`, produced by run `51144486918`
on commit `24f6f1a2b0e6378ca44cbcbee649c2d36310b4b7`. Check the artifact's own `SHA256SUMS`
against its installer before you run it.

## What this check does not cover

- Code signing. The build is unsigned; SmartScreen will warn.
- The public-build privacy scan. It is skipped only for `--internal-test` builds.
- LGPL and EDB licence review, and the right to redistribute the Microsoft VC++ runtime.
- `KEY-NO-REPLY`: the 60-second guard is not triggered by a normal start, so this check does not provoke it.
- Any machine other than the one you use. A CI runner or Windows on ARM does not count.

## Before you start

1. Use a Windows 11 x64 user account that has never run Renaski. Note the Windows build.
2. Run `windows-clean-machine-record.ps1` with `-Stage before-install` (see the script's header).
3. Confirm: no `Renaski` folder under `%LOCALAPPDATA%\Programs`, no Renaski or `postgres.exe`
   process, and the report shows the VC++ runtime state. Record whether it is installed and at what version.

## Steps, in order

1. **Get the artifact.** Download `renaski-internal-test-only-win-x64` from the run page. Unzip it
   into a new empty folder. Check the installer against `SHA256SUMS` in the same folder.
   Write the hash and the time down.
2. **Install normally, with UAC.** Run the installer as the normal user. Accept the UAC prompt if
   Microsoft's VC++ installer asks for one. Record the installer's exit code.
   Expected: exit code `0`. Setup must not mention a running Renaski, because none was open.
3. **First launch.** Start Renaski from the Start menu. Expected: the main screen appears without a
   restart, and no "cannot open its protected data" message appears. Take a screenshot.
4. **Switch language to Hebrew.** Use the language menu. Expected: the page reloads in Hebrew, with
   no "foreign origin" or blank page. Take a screenshot.
5. **Normal quit.** Use File > Exit. Wait 30 seconds. Expected: no `Renaski.exe` and no `postgres.exe`
   processes remain. Run the script with `-Stage after-exit`.
6. **Reinstall the same version.** Run the same installer again over the installed copy, with Renaski
   closed. Expected: setup completes with exit code `0`, and your data folder is unchanged.
7. **Uninstall.** Use Settings > Apps > Installed apps > Renaski > Uninstall. Expected: the program is removed,
   and `%LOCALAPPDATA%\Renaski Desktop` is still there (Renaski never deletes your data). Run the script
   with `-Stage after-uninstall`.
8. **Record.** Save the report from the Desktop, the screenshots, and every exit code. Write down the
   Windows build and the time of each step.

## What a failure looks like

Any exit code other than `0` at steps 2, 6 or 7, any protected-data message at step 3, a blank page at step 4,
or a process still running at step 5 is a failure. Save the report and the Desktop log
(`%LOCALAPPDATA%\Renaski Desktop\logs\desktop.log`) and stop. Do not kill processes or delete folders to
make the next step pass.
