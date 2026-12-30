# Renaski for Windows (in preparation)

There is no public Windows release. This page is for whoever builds and
validates the Windows x64 app; nothing here says it is ready.

## What it is

An installer for one Windows account (`%LOCALAPPDATA%\Programs\renaski`), x64,
without administrator rights, application ID `io.github.kereneyal.renaski`.

## Where the data is

`%LOCALAPPDATA%\Renaski Desktop`: the database, the encrypted copies, the logs
and the sealed keys. **Uninstalling leaves this folder.** To remove the data
too, delete the folder yourself after uninstalling. The installer and the
uninstaller refuse electron-builder's `--delete-app-data` option and change
nothing when it is given: on Windows it would remove `%APPDATA%\Renaski`, the
folder of Renaski run from source. A source install
(`npm start`) keeps its own data in `%APPDATA%\Renaski`; the two never meet.

When the account's folder name is not plain English and the disk keeps no
short (8.3) names, Renaski makes a hidden folder
`C:\ProgramData\Renaski-<your account's SID>` holding two links, `pkg` and
`data`, so the built-in database can be reached by a plain path. Only your
account can open it, it holds no data, and the uninstaller removes it. If such
a folder exists and was not made by your account, Renaski does not use or
change it and stops with a message naming it (ADR 1076).

Keep the folder whole. `secret-key.json` is protected by Windows for the
account that made it, with part of what it needs in `shell\Local State`.
Without either, on another computer or under another account, Renaski refuses
to open the data. To move to another computer, use an encrypted backup and its
recovery code, not a copy of the folder.

One exception: if `secret-key.json` does not open but nothing has been
protected with it yet (no `secrets.sealed.json`, `db.json` or database), Renaski
renames it to `secret-key.json.unusable-<date and time>`, keeps it, and makes a
new key. Once data exists, nothing is ever replaced or deleted. Losing the key
after that is not recoverable in this version except from an encrypted backup;
a reset that keeps the database is an open decision.

## Closing Renaski for an update or uninstall

Setup asks Renaski to stop through its stop file and waits up to two minutes
for the app and its database. It never ends a process by force. If something
still runs from Renaski's folder, Setup names it and asks you to close Renaski,
or to sign out of Windows and back in, then choose Retry.

Setup is a 32-bit program; the check runs 64-bit PowerShell, because the
32-bit one cannot read where a 64-bit Renaski runs from, and when Windows does
not answer it says so and changes nothing (#314). The uninstaller of 2.64.1
and earlier still has the blind check: close Renaski yourself before you
update from it or uninstall it.

## How secrets are kept

A random 256-bit key, protected by Windows (DPAPI, through Electron's
safeStorage), seals every stored key and the database's password with
AES-256-GCM. The key goes from the window's process to the launcher, the worker
and the dashboard over their private channels, never through a file, a command
line or the environment. There is no unprotected fallback: if Windows cannot
protect or open the key, Renaski does not start.

The worker and the dashboard receive the database address, password included,
in their process environment, as on macOS. Programs of the same Windows account
can read that; it is not on disk.

## Checks

| Command | What it does | Where |
| --- | --- | --- |
| `npm run test:changed` | Type checks and the tests a change can affect | anywhere |
| `npm run drill:sealed` | The built launcher and the real Postgres in a sealed profile | anywhere, after `npm run build` |
| `npm run desktop:build:win -- --out <new folder> --unpacked-only --gnu-libraries <folder>` | Everything but the installer; the folder holds libiconv-2.dll and libintl-9.dll from the "Windows GNU libraries from source" workflow, and only the digests `record.json` records are accepted | anywhere |
| `npm run desktop:build:win -- --out <new folder> --prerequisite <vc_redist.x64.exe> --gnu-libraries <folder> --internal-test` | The unsigned internal installer | Windows x64 |
| `npm run desktop:verify:win -- --app <folder> [--public-release]` | DLL imports, FFmpeg, SBOM, privacy gate; with the flag, also what publishing waits for | anywhere |
| `npm run desktop:smoke:win -- --app <folder>` | Starts, checks and stops the real app | Windows x64 |

A daily commit needs the first one. The build commands are for a change to the
package, and the whole suite (`npm test`) runs once before a change is handed over.

## What stands in the way

`third-party/windows/record.json` lists it, and `--public-release` fails while
anything is listed. Two kinds:

- **No installer at all yet.** Postgres needs `vcruntime140.dll` and
  `msvcp140.dll`, and the second needs `vcruntime140_1.dll`; Windows includes none of them. Microsoft lets licensed
  Visual Studio users redistribute them. Until the owner's licence and the
  notice are in the record, the build refuses.
- **No public release.** LGPL sources and their provenance, licence texts,
  signing, and acceptance on a clean Windows 11 x64 machine. A hosted CI runner
  or Windows on ARM does not count as that machine.

A release that carries only a Windows installer must not be marked as the
repository's latest release: the update check asks for that one, and other
systems would then not see their own newer release. They are never offered the
Windows one.

## The GNU libraries

EDB's Postgres bundle carries `libiconv-2.dll` and `libintl-9.dll` (LGPL), whose
builder and source were never stated. The package replaces them with GNU
libiconv 1.19.1 and `gettext-runtime/intl` of gettext 1.0, built by
`desktop/scripts/build-gnu-dlls.sh`: GNU's release tarballs, held to their
SHA-256 and to the signer's key, built unmodified with mingw-w64 UCRT in a
Debian image named by digest, with the toolchain at exact versions from a dated
snapshot (`third-party/windows/record.json` → `gnuLibraries`). The build is
byte-for-byte reproducible: the workflow builds twice on separate runners and
compares. `desktop:build:win` takes the result with `--gnu-libraries` and
refuses any other bytes. A new build that differs (a new release, another
toolchain) is a reviewed change to the recorded digests, never an automatic one.
