import type { WindowsRecord } from './win-record';
import { FETCH } from './win-prereq';

/** Printed on the internal installer, its manifest and its report. Nothing marked with it may be published. */
export const INTERNAL_MARKER = 'INTERNAL TEST ONLY — NOT FOR PUBLIC DISTRIBUTION';

/** The Microsoft runtime DLLs. Renaski never ships them; Microsoft's installer, downloaded at install time, puts them on the machine. */
export const MICROSOFT_RUNTIME_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'] as const;

export type PrivacyPlan = { mode: 'scan' } | { mode: 'skip-internal' } | { refuse: string };

/**
 * Which privacy step applies. A public build always scans; with no private terms the scan is not performed, which blocks.
 * Only `--internal-test` skips the scan, and it never takes synthetic terms or clears anything for publishing.
 */
export function privacyPlan(options: { internalTest: boolean; synthetic: boolean }): PrivacyPlan {
  if (options.internalTest && options.synthetic) return { refuse: '--internal-test and --synthetic-terms cannot be combined' };
  if (options.internalTest) return { mode: 'skip-internal' };
  return { mode: 'scan' };
}

/**
 * Whether the three Microsoft DLLs may be missing from the payload (ADR 1081): only when the installer script runs
 * the prerequisite before Renaski starts, downloads Microsoft's installer through the checked fetch script instead
 * of carrying it, its minimum matches the record, and no such DLL is in the app.
 */
export function prerequisiteDeliveryProblems(input: { record: WindowsRecord; installerScript: string; fetchScript: string; appFileNames: readonly string[] }): string[] {
  const problems: string[] = [];
  const nsh = input.installerScript;
  if (!/^\s*!insertmacro renaskiPrerequisite\b/m.test(nsh)) problems.push('the installer script does not run the Microsoft prerequisite');
  if (/^\s*!define RENASKI_PREREQ_FILE\b/m.test(nsh) || /^\s*File\b[^\n]*vc_redist/im.test(nsh)) problems.push("the installer script carries Microsoft's installer; ADR 1081 downloads it at install time");
  if (!/^\s*File \/oname=\$PLUGINSDIR\\vc-runtime-fetch\.ps1 "\$\{RENASKI_PREREQ_FETCH\}"/m.test(nsh)) problems.push('the installer script does not run the checked download script');
  const url = /!define RENASKI_PREREQ_URL "([^"]+)"/.exec(nsh)?.[1];
  if (url !== FETCH.url || url !== input.record.msvcRuntime.source.url) problems.push(`the installer downloads from ${url ?? 'nowhere'}, not Microsoft's permalink ${FETCH.url}`);
  if (!input.fetchScript.includes(`$Url = '${FETCH.url}'`)) problems.push("the download script does not fetch Microsoft's permalink");
  if (!input.fetchScript.includes(`$Publisher = '${FETCH.publisher}'`)) problems.push('the download script does not require Microsoft Corporation as the signer');
  const [major, minor, build, rbuild] = input.record.msvcRuntime.source.version.split('.');
  const minimum = { MIN_MAJOR: major, MIN_MINOR: minor, MIN_BLD: build, MIN_RBLD: rbuild, MIN_TEXT: input.record.msvcRuntime.source.version };
  for (const [name, value] of Object.entries(minimum)) {
    const m = new RegExp(`!define RENASKI_PREREQ_${name} "?([^"\\s]+)"?`).exec(nsh);
    if (!m || m[1] !== value) problems.push(`the installer minimum RENASKI_PREREQ_${name} is not the record's ${value}`);
  }
  const present = input.appFileNames.map((n) => n.split(/[\\/]/).pop()!.toLowerCase());
  for (const dll of MICROSOFT_RUNTIME_DLLS) if (present.includes(dll)) problems.push(`${dll} is in the Renaski payload; the prerequisite installs it instead`);
  if (present.includes('vc_redist.x64.exe')) problems.push("vc_redist.x64.exe is in the Renaski payload; setup downloads it from Microsoft instead");
  return problems;
}

/** The manifest written beside an internal installer. It says what it is and that it cannot be published. */
export function internalManifest(input: { commit: string; installer: string; installerSha256: string; recordVersion: string }) {
  return {
    marker: INTERNAL_MARKER,
    commit: input.commit,
    installer: input.installer,
    installerSha256: input.installerSha256,
    prerequisite: { delivery: 'downloaded from Microsoft at install time (ADR 1081)', url: FETCH.url, minimumVersion: input.recordVersion },
    signed: false,
    publish: 'never',
    release: 'blocked',
    privacyScan: 'skipped (internal test only)',
  };
}

/**
 * What electron-builder is told about the app when it makes the installer from the packaged app. A one-click,
 * per-user NSIS installer names its folder under %LOCALAPPDATA%\Programs after the PROJECT's package name, which
 * is the desktop shell's development package ("renaski-desktop-dev"); the person sees that folder. It is named after
 * the product instead, and its version (shown in Windows' installed apps) is the app's, not the shell package's
 * 0.0.0. Only the installer step gets this: the packaged app's own package.json is not rewritten. An install made
 * before keeps its folder, because the installer reuses the InstallLocation it recorded.
 */
export function installerMetadataArgs(productName: string, version: string): string[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._+-]*$/.test(productName)) throw new Error(`"${productName}" cannot name a Windows folder as it stands`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is not a release version`);
  return [`--config.extraMetadata.name=${productName}`, `--config.extraMetadata.version=${version}`];
}
