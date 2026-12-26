import type { WindowsRecord } from './win-record';

/** Printed on the internal installer, its manifest and its report. Nothing marked with it may be published. */
export const INTERNAL_MARKER = 'INTERNAL TEST ONLY — NOT FOR PUBLIC DISTRIBUTION';

/** The Microsoft runtime DLLs. Renaski never ships them; the verified prerequisite installs them on the machine. */
export const MICROSOFT_RUNTIME_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'] as const;

export interface PrerequisiteFacts {
  sha256: string;
  fileVersion: string | null;
  authenticodeStatus: string;
  subject: string | null;
}

/** Every way the official prerequisite can differ from the observed record. Empty means it may be used. */
export function prerequisiteProblems(record: WindowsRecord, facts: PrerequisiteFacts): string[] {
  const want = record.msvcRuntime.source;
  const problems: string[] = [];
  if (facts.sha256 !== want.sha256) problems.push(`sha256 ${facts.sha256} is not the recorded ${want.sha256}`);
  if (facts.fileVersion !== want.version) problems.push(`FileVersion ${facts.fileVersion ?? 'missing'} is not the recorded ${want.version}`);
  if (facts.authenticodeStatus !== 'Valid') problems.push(`Authenticode status is ${facts.authenticodeStatus}, not Valid`);
  if (!facts.subject?.startsWith('CN=Microsoft Corporation,')) problems.push('Authenticode subject is not Microsoft Corporation');
  return problems;
}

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
 * Whether the three Microsoft DLLs may be missing from the payload: only when the verified prerequisite is staged,
 * the installer script runs it before Renaski starts, its minimum matches the record, and no such DLL is in the app.
 */
export function prerequisiteDeliveryProblems(input: { record: WindowsRecord; installerScript: string; appFileNames: readonly string[]; prerequisiteStaged: boolean }): string[] {
  const problems: string[] = [];
  if (!input.prerequisiteStaged) problems.push('the verified Microsoft prerequisite is not staged for the installer');
  if (!/^\s*!insertmacro renaskiPrerequisite\b/m.test(input.installerScript)) problems.push('the installer script does not run the Microsoft prerequisite');
  if (!/RENASKI_PREREQ_FILE\s+"\$\{BUILD_RESOURCES_DIR\}\\prerequisites\\vc_redist\.x64\.exe"/.test(input.installerScript)) problems.push('the installer script does not read the staged prerequisite from BUILD_RESOURCES_DIR');
  const [major, minor, build, rbuild] = input.record.msvcRuntime.source.version.split('.');
  const minimum = { MIN_MAJOR: major, MIN_MINOR: minor, MIN_BLD: build, MIN_RBLD: rbuild, MIN_TEXT: input.record.msvcRuntime.source.version };
  for (const [name, value] of Object.entries(minimum)) {
    const m = new RegExp(`!define RENASKI_PREREQ_${name} "?([^"\\s]+)"?`).exec(input.installerScript);
    if (!m || m[1] !== value) problems.push(`the installer minimum RENASKI_PREREQ_${name} is not the record's ${value}`);
  }
  const present = input.appFileNames.map((n) => n.split(/[\\/]/).pop()!.toLowerCase());
  for (const dll of MICROSOFT_RUNTIME_DLLS) if (present.includes(dll)) problems.push(`${dll} is in the Renaski payload; the prerequisite installs it instead`);
  return problems;
}

/** The manifest written beside an internal installer. It says what it is and that it cannot be published. */
export function internalManifest(input: { commit: string; installer: string; installerSha256: string; prerequisite: PrerequisiteFacts; recordVersion: string }) {
  return {
    marker: INTERNAL_MARKER,
    commit: input.commit,
    installer: input.installer,
    installerSha256: input.installerSha256,
    prerequisite: { ...input.prerequisite, recordVersion: input.recordVersion },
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
