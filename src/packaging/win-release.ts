// The Windows release candidate (v2.64.1 joint launch): what makes an installer a
// candidate for publication rather than an internal test, and what it says about itself.
//
// A candidate is the exact file the owner tests and attests, so the items that are
// closed by a test or an attestation ON that file may still be open when it is built.
// An item that is closed by engineering (a licence text, a payload change) may not:
// such a candidate would be a different file from the one that ships.
//
// Pure: no I/O. `src/scripts/desktop-build-win.ts --release-candidate` is its caller.

/** The public installer's file name. The site and the release notes name it. */
import { FETCH } from './win-prereq';

export const releaseInstallerName = (version: string): string => `Renaski-Setup-${version}-x64.exe`;

/**
 * Every Windows file of a release, beside the macOS ones of the same version. "windows" is in each
 * name because the Intel Mac's files already say "x64".
 */
export function candidateAssetNames(version: string) {
  return {
    installer: releaseInstallerName(version),
    notices: `Renaski-${version}-windows-x64-THIRD_PARTY_NOTICES.txt`,
    sbom: `Renaski-${version}-windows-x64.cdx.json`,
    manifest: `Renaski-${version}-windows-x64-candidate-manifest.json`,
    sums: 'SHA256SUMS',
  };
}

/** electron-builder's own template for the same name (it fills in the version and the extension). */
export const RELEASE_ARTIFACT_TEMPLATE = 'Renaski-Setup-${version}-x64.${ext}';

/**
 * Open items a candidate may carry: each is closed by a run or an owner's attestation
 * bound to the candidate's digest (or, for signing, by signing that very file).
 */
export const CLOSED_ON_THE_CANDIDATE = [
  'msvc-runtime',
  'lgpl-replacement',
  'd3dcompiler-removal',
  'signing',
  'clean-windows-acceptance',
  'unicode-no-short-names',
] as const;

const ON_CANDIDATE: ReadonlySet<string> = new Set(CLOSED_ON_THE_CANDIDATE);

/** Splits the record's open items into those the candidate carries and those that refuse it. */
export function splitOpenItems(openIds: readonly string[]): { carried: string[]; refusing: string[] } {
  const carried: string[] = [];
  const refusing: string[] = [];
  for (const id of openIds) (ON_CANDIDATE.has(id) ? carried : refusing).push(id);
  return { carried, refusing };
}

export interface CandidateRequest {
  /** `openForRelease` ids of third-party/windows/record.json at the built commit. */
  openIds: readonly string[];
  internalTest: boolean;
  unpackedOnly: boolean;
  version: string;
}

/** Why this build may not be a release candidate, or null when it may. */
export function candidateRefusal(request: CandidateRequest): string | null {
  if (request.internalTest) return '--release-candidate and --internal-test are two different builds; pick one';
  if (request.unpackedOnly) return '--release-candidate makes an installer; --unpacked-only makes none';
  if (!/^\d+\.\d+\.\d+$/.test(request.version)) return `--release-candidate needs a release version in package.json, not ${request.version}`;
  const { refusing } = splitOpenItems(request.openIds);
  if (refusing.length > 0) return `record.json still lists items engineering must close before a candidate: ${refusing.join(', ')}`;
  return null;
}

export type PrivacyScan = 'personal' | 'synthetic';

export interface CandidateManifestInput {
  commit: string;
  version: string;
  installer: string;
  installerSha256: string;
  /** The minimum Microsoft runtime setup requires; setup downloads Microsoft's installer when it is missing (ADR 1081). */
  runtimeMinimum: string;
  openIds: readonly string[];
  privacyScan: PrivacyScan;
}

/**
 * The manifest written beside a candidate. It never calls itself publishable: what is
 * still to be done to this exact file is listed, and the release step reads it.
 */
export function candidateManifest(input: CandidateManifestInput) {
  const { carried } = splitOpenItems(input.openIds);
  const toDo = [...carried];
  if (input.privacyScan === 'synthetic') toDo.push('privacy-scan-personal');
  return {
    format: 'renaski-win-release-candidate/1',
    commit: input.commit,
    version: input.version,
    installer: input.installer,
    installerSha256: input.installerSha256,
    signed: false,
    publishable: false,
    prerequisite: { delivery: 'downloaded from Microsoft at install time (ADR 1081)', url: FETCH.url, minimumVersion: input.runtimeMinimum },
    privacyScan: input.privacyScan,
    // Each item is closed on THIS digest; signing changes the digest, so the attestations follow the signed file.
    stillToDoOnThisFile: toDo,
  };
}

/** One line of SHA256SUMS, in the format `sha256sum -c` and `Get-FileHash` comparisons read. */
export const sumsLine = (name: string, sha256: string): string => `${sha256}  ${name}\n`;
