import { controlModule } from './native-prune';

/*
 * The Windows Postgres bundle: what of it can run, what every DLL asks for, and
 * what goes. Pure. Windows looks for a DLL beside the program that started
 * (native/bin, for the server and every module it loads) and in the system
 * folder, so a name is resolved by a file in native/bin, a Windows system DLL
 * of the list below, or it is missing — and a missing one fails the build.
 */

/**
 * System DLLs every Windows 11 x64 carries, and the app may ask for. Added to
 * only after someone has checked the DLL ships with Windows itself: the Visual
 * C++ runtime does not, whatever a developer's machine has.
 */
const WINDOWS_SYSTEM = new Set([
  'advapi32.dll', 'bcrypt.dll', 'bcryptprimitives.dll', 'bthprops.cpl', 'cfgmgr32.dll', 'comctl32.dll', 'comdlg32.dll', 'crypt32.dll', 'cryptui.dll', 'd3d11.dll', 'd3d12.dll', 'd3d9.dll', 'dbghelp.dll', 'dcomp.dll', 'dhcpcsvc.dll', 'dwmapi.dll',
  'dwrite.dll', 'dxgi.dll', 'dxva2.dll', 'fontsub.dll', 'gdi32.dll', 'hid.dll', 'imm32.dll', 'iphlpapi.dll', 'kernel32.dll', 'mf.dll', 'mfplat.dll', 'mfreadwrite.dll', 'mmdevapi.dll', 'msi.dll', 'msvcrt.dll', 'ncrypt.dll', 'netapi32.dll', 'ntdll.dll', 'ole32.dll',
  'oleacc.dll', 'oleaut32.dll', 'pdh.dll', 'powrprof.dll', 'propsys.dll', 'psapi.dll', 'rpcrt4.dll', 'secur32.dll', 'setupapi.dll', 'shcore.dll', 'shell32.dll', 'shlwapi.dll', 'tbs.dll', 'uiautomationcore.dll', 'urlmon.dll', 'user32.dll', 'userenv.dll',
  'usp10.dll', 'uxtheme.dll', 'version.dll', 'wer.dll', 'wevtapi.dll', 'winhttp.dll', 'wininet.dll', 'winmm.dll', 'winspool.drv', 'wintrust.dll', 'winusb.dll', 'wldap32.dll', 'ws2_32.dll', 'wtsapi32.dll',
]);
/** API sets are names Windows itself maps; the universal C runtime is behind the `crt` ones, and part of Windows 10 and later. */
const API_SET = /^(?:api|ext)-ms-win-[a-z0-9-]+\.dll$/;

const isWindowsSystemDll = (name: string): boolean => WINDOWS_SYSTEM.has(name) || API_SET.test(name);

export interface WinBinary {
  /** Forward-slash path, as the caller names files. */
  path: string;
  imports: readonly string[];
}

export interface MissingImport {
  path: string;
  missing: string;
}

const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1).toLowerCase();

/** Every import that neither the folder of the program (`beside`, file names) nor Windows resolves. */
export function unresolvedImports(binaries: readonly WinBinary[], beside: Iterable<string>): MissingImport[] {
  const near = new Set([...beside].map((n) => n.toLowerCase()));
  return binaries.flatMap((b) => b.imports.filter((i) => !near.has(i) && !isWindowsSystemDll(i)).map((missing) => ({ path: b.path, missing })));
}

/** The programs the launcher starts; everything kept in native/bin is here because one of them, or a module that loads, needs it. */
const PROGRAMS = ['postgres.exe', 'initdb.exe', 'pg_ctl.exe'];
/**
 * Modules that can load but that Renaski never uses, removed with their extension. Each is here after a person
 * checked that no migration creates its extension. `pgxml` is contrib's xml2, the one module that asks for
 * libxslt.dll, which states no version and has no licence text on record: it goes with it.
 */
const UNUSED_MODULES = new Set(['pgxml']);
/** Client libraries the vendor also leaves in native/lib: nothing loads them from there. */
const CLIENT_COPIES = new Set(['libpq.dll', 'libecpg.dll', 'libecpg_compat.dll', 'libpgtypes.dll']);

export interface WinPrunePlan {
  /** Paths under native/ to remove, sorted. */
  remove: string[];
  /** Modules that cannot load on any machine, with what they lack. */
  unloadable: MissingImport[];
}

export interface WinPruneInput {
  bin: readonly WinBinary[];
  lib: readonly WinBinary[];
  /** File names in native/lib that are not PE (import libraries for a compiler). */
  libOther: readonly string[];
  controls: readonly { name: string; text: string }[];
  /** Every file name in native/share/extension. */
  extensionFiles: readonly string[];
  /**
   * Every file under native/share/locale: the server's messages in other
   * languages. Renaski's cluster speaks the C locale and the macOS bundle has
   * none of them. Upstream's also carry their translators' own home folders.
   */
  catalogs: readonly string[];
  /** Names the build supplies itself (the Microsoft runtime): not a reason to drop a module. */
  supplied: ReadonlySet<string>;
}

/**
 * Derived from the files' own import tables, never from a list of names: a
 * module that asks for an interpreter the bundle lacks goes with its extension,
 * and a library no kept file asks for goes too. `EXPECTED_WIN_REMOVED` then
 * holds the result to what a person has looked at.
 */
export function planWinPrune(input: WinPruneInput): WinPrunePlan {
  const binNames = new Map(input.bin.map((b) => [base(b.path), b]));
  for (const p of PROGRAMS) if (!binNames.has(p)) throw new Error(`the Postgres bundle has no ${p}`);
  const modules = input.lib.filter((l) => !CLIENT_COPIES.has(base(l.path)));
  const unloadable = unresolvedImports(modules, [...binNames.keys(), ...input.supplied]);
  const dead = new Set([...unloadable.map((u) => u.path), ...modules.filter((m) => UNUSED_MODULES.has(base(m.path).replace(/\.dll$/, ''))).map((m) => m.path)]);

  const keep = new Set<string>();
  const want = [...PROGRAMS, ...modules.filter((m) => !dead.has(m.path)).flatMap((m) => m.imports)];
  while (want.length > 0) {
    const name = want.pop()!;
    const file = binNames.get(name);
    if (!file || keep.has(name)) continue;
    keep.add(name);
    want.push(...file.imports);
  }
  const deadModules = new Set([...dead].map((p) => base(p).replace(/\.dll$/, '')));
  const extensions = input.controls.filter((c) => deadModules.has((controlModule(c.text) ?? '').toLowerCase())).map((c) => c.name.replace(/\.control$/, ''));
  const scripts = input.extensionFiles.filter((f) => extensions.some((e) => f === `${e}.control` || f.startsWith(`${e}--`)));
  const remove = [
    ...input.bin.filter((b) => !keep.has(base(b.path))).map((b) => b.path),
    ...input.lib.filter((l) => dead.has(l.path) || CLIENT_COPIES.has(base(l.path))).map((l) => l.path),
    ...input.libOther.map((n) => `lib/${n}`),
    ...scripts.map((n) => `share/extension/${n}`),
    ...input.catalogs.map((n) => `share/locale/${n}`),
  ];
  return { remove: [...new Set(remove)].sort(), unloadable };
}

/** The reviewed result for @embedded-postgres/windows-x64 16.16.0-beta.19: how many files go, and the digest of their sorted names. */
export const EXPECTED_WIN_REMOVED = { count: 519, sha256: '84ea0a58360f3c032cc6356de21c071ffce6e316f2f62453475822ac5aa524f2' };
