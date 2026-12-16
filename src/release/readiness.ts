import { identityProblems, type Identity } from '../packaging/identity';
import type { AttestationFacts, AttestationRecord, ReleaseSubjects } from './attestations';
import { gateState, newLedger, type Digests, type Ledger, type TermSource } from './ledger';
import { GATES, type Gate, type Stage } from './model';

/*
 * What a person must have decided before a build can be a release (ADR 1064,
 * P3-M1b2a). Pure. The identity record must be final, the icon must be one the
 * owner has the right to use and not the stock one, and the privacy terms must be
 * the owner's own. The attestations in desktop/release-gates.json say the same
 * things in a person's name; this reads the facts in the repository, so a gate
 * marked passed cannot stand in for a record that still says local-QA.
 */

export interface ReadinessFacts {
  identity: Identity;
  /** `iconRights(provenance).established` */
  iconRightsEstablished: boolean;
  /** The SBOM still reports the stock icon. */
  stockIcon: boolean;
  termSource: TermSource;
}

export function releaseReadinessProblems(f: ReadinessFacts): string[] {
  const problems = identityProblems(f.identity, { release: true }).map((p) => `identity: ${p}`);
  if (!f.iconRightsEstablished) problems.push("icon: the owner has not confirmed the right to use the mark as the application icon");
  if (f.stockIcon) problems.push('icon: the package still carries electron-builder\'s stock icon');
  if (f.termSource !== 'personal') problems.push("privacy: a release is scanned with the owner's own terms, not synthetic ones");
  return problems;
}

/** The facts a release's attestations are about, read from the repository's own records. A fact the records do not state is left unknown, never guessed. */
export function subjectsFromRepository(texts: { identity: string; desktopPackage: string; licenseIndex: string; approvedIconSha256?: string; lgplSources?: string }): ReleaseSubjects {
  const identity = JSON.parse(texts.identity) as { appId?: unknown };
  const pkg = JSON.parse(texts.desktopPackage) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const index = JSON.parse(texts.licenseIndex) as {
    components?: { id?: unknown; version?: unknown }[];
    bindings?: {
      electron?: { version?: unknown; chromium?: unknown };
      postgresBundle?: {
        edbArchive?: { sha256?: unknown };
        payloadLibraries?: { libssl?: { sourceSha256?: unknown; canonicalSha256?: unknown }; libcrypto?: { sourceSha256?: unknown; canonicalSha256?: unknown } };
      };
    };
  };
  const versionOf = (id: string): string | undefined => {
    const v = index.components?.find((c) => c.id === id)?.version;
    return typeof v === 'string' && /^\d+(\.\d+)+$/.test(v) ? v : undefined;
  };
  // The digests the OpenSSL libraries are pinned by (src/sbom/openssl-pins.ts): the npm source digest and the canonical one. Only a well-formed digest is a fact.
  const digest = (v: unknown): string | undefined => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : undefined);
  const bundle = index.bindings?.postgresBundle;
  const libssl = digest(bundle?.payloadLibraries?.libssl?.sourceSha256);
  const libcrypto = digest(bundle?.payloadLibraries?.libcrypto?.sourceSha256);
  const libsslCanonical = digest(bundle?.payloadLibraries?.libssl?.canonicalSha256);
  const libcryptoCanonical = digest(bundle?.payloadLibraries?.libcrypto?.canonicalSha256);
  const edbArchive = digest(bundle?.edbArchive?.sha256);
  const electron = pkg.devDependencies?.electron ?? pkg.dependencies?.electron;
  // The record's Chromium counts only while the record is about the pinned Electron: after a pin moves, it describes another build.
  const bound = index.bindings?.electron;
  const chromium = typeof bound?.chromium === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(bound.chromium) && bound.version === electron ? bound.chromium : undefined;
  // The LGPL pins count only while they are for the pinned Electron: after a pin moves, they describe another build's source.
  const lgpl = texts.lgplSources ? (JSON.parse(texts.lgplSources) as { ffmpeg?: { version?: unknown; electron?: { version?: unknown }; sourceArchive?: { sha256?: unknown } }; libiconv?: { version?: unknown; sha256?: unknown } }) : undefined;
  const lgplBound = Boolean(electron && lgpl?.ffmpeg?.electron?.version === electron);
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
  const ffmpegVersion = lgplBound ? text(lgpl?.ffmpeg?.version) : undefined;
  const ffmpegSource = lgplBound ? digest(lgpl?.ffmpeg?.sourceArchive?.sha256) : undefined;
  const iconvVersion = lgplBound && typeof lgpl?.libiconv?.version === 'string' && /^\d+(\.\d+)+$/.test(lgpl.libiconv.version) ? lgpl.libiconv.version : undefined;
  const iconvSource = lgplBound ? digest(lgpl?.libiconv?.sha256) : undefined;
  return {
    ...(typeof identity.appId === 'string' && { bundleId: identity.appId }),
    ...(texts.approvedIconSha256 && { iconSha256: texts.approvedIconSha256 }),
    // An exact pin only: a range is not a version anybody reviewed.
    ...(electron && /^\d+\.\d+\.\d+$/.test(electron) && { electronVersion: electron }),
    ...(electron && /^\d+\.\d+\.\d+$/.test(electron) && chromium && { chromiumVersion: chromium }),
    ...(versionOf('postgresql') && { postgresVersion: versionOf('postgresql') }),
    ...(versionOf('openssl') && { opensslVersion: versionOf('openssl') }),
    ...(libssl && { libsslSha256: libssl }),
    ...(libcrypto && { libcryptoSha256: libcrypto }),
    ...(libsslCanonical && { libsslCanonicalSha256: libsslCanonical }),
    ...(libcryptoCanonical && { libcryptoCanonicalSha256: libcryptoCanonical }),
    ...(edbArchive && { postgresArchiveSha256: edbArchive }),
    ...(ffmpegVersion && { ffmpegVersion }),
    ...(ffmpegSource && { ffmpegSourceSha256: ffmpegSource }),
    ...(iconvVersion && { libiconvVersion: iconvVersion }),
    ...(iconvSource && { libiconvSourceSha256: iconvSource }),
  };
}

export interface GateRow {
  id: string;
  stage: Stage;
  kind: Gate['kind'];
  holds: boolean;
  why?: string;
}

/**
 * Every release gate as a release would judge it now: attestations against the facts they are about, machine gates
 * against a release ledger (none, before a release has run, so none of them holds). Nothing is marked passed that a
 * release would not accept.
 */
export function finalGateReport(input: { record: AttestationRecord; facts: AttestationFacts; ledger?: Ledger; current?: Digests }): { rows: GateRow[]; holding: number } {
  const ledger = input.ledger ?? newLedger({ mode: 'release', commit: '', termSource: 'personal' });
  const rows = GATES.map((g): GateRow => {
    const s = gateState(g, { record: input.record, ledger, current: input.current ?? {}, strict: true, facts: input.facts });
    return { id: g.id, stage: g.stage, kind: g.kind, holds: s.passed, ...(s.why && { why: s.why }) };
  });
  return { rows, holding: rows.filter((r) => r.holds).length };
}
