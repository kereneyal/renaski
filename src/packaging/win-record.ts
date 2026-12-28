import { z } from 'zod';

/*
 * third-party/windows/record.json: the files the Windows app takes from outside
 * npm, each held to its digest, and what still stands in the way of a public
 * release. Pure. A field nobody could prove is null there, and null blocks.
 */

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

const RuntimeFile = z.object({
  name: z.string().regex(/^[a-z0-9_]+\.dll$/),
  version: z.string().regex(/^\d+\.\d+\.\d+\.\d+$/),
  bytes: z.number().int().positive(),
  sha256: Hex64,
  signer: z.string().min(1),
  issuer: z.string().min(1),
});

const RecordSchema = z.object({
  format: z.literal('renaski-windows-record/1'),
  electron: z.object({
    version: z.string(),
    url: z.string().url(),
    zipSha256: Hex64,
    /**
     * Files of Electron's zip the package leaves out, each with why it may: today only d3dcompiler_47.dll, which
     * Windows 10 and 11 carry in System32 and Chromium falls back to when the app's folder has none.
     */
    omit: z.array(z.object({ file: z.string().regex(/^[A-Za-z0-9_.-]+\.dll$/), why: z.string().min(20) })).default([]),
  }),
  ffmpeg: z.object({
    url: z.string().url(),
    zipSha256: Hex64,
    dllSha256: Hex64,
    codecs: z.string().min(10),
    /**
     * Where the Windows ffmpeg.dll comes from, as reviewed: the Chromium release Electron builds it from, the commit that
     * release's DEPS pins, and the Windows x64 configuration at that commit, held to its digest.
     */
    provenance: z.object({
      chromium: z.string().regex(/^\d+\.\d+\.\d+\.\d+$/),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      config: z.object({ path: z.string(), sha256: Hex64, license: z.string(), decoders: z.string() }),
      how: z.string().min(10),
    }).optional(),
  }),
  postgres: z.object({ package: z.string(), version: z.string(), integrity: z.string().startsWith('sha512-'), evidence: z.string() }),
  msvcRuntime: z.object({
    files: z.array(RuntimeFile).min(1),
    source: z.object({ url: z.string().url(), resolvedUrl: z.string().url(), version: z.string(), sha256: Hex64, how: z.string() }),
    redistribution: z.object({
      documents: z.array(z.string().url()).min(1),
      condition: z.string().min(10),
      /** The owner's own statement that they are a licensed Visual Studio user, with the edition and the date. Null: the files may not ship. */
      ownerLicence: z.object({ edition: z.string().min(3), declared: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable(),
      notice: z.string().nullable(),
      /** The package licence of the runtime version, once verified: `PENDING_…` until then. Absent in records made before it. */
      packageLicence: z.string().optional(),
      /** What is still unverified about the runtime package; any entry keeps the runtime blocked. */
      pendingVerification: z.array(z.string()).default([]),
    }),
  }),
  /**
   * The two LGPL libraries of the Postgres bundle, built from GNU's source by desktop/scripts/build-gnu-dlls.sh in
   * place of EDB's copies. A file's digest is recorded by a reviewed change once two independent clean builds gave
   * the same bytes; until then it is null and no package is made.
   */
  gnuLibraries: z.object({
    script: z.literal('desktop/scripts/build-gnu-dlls.sh'),
    toolchain: z.object({ image: z.string().regex(/@sha256:[0-9a-f]{64}$/), snapshot: z.string().url(), packages: z.record(z.string(), z.string().min(1)) }),
    sources: z.array(z.object({ name: z.string(), url: z.string().url(), sha256: Hex64, signer: z.string().regex(/^[0-9A-F]{40}$/) })).length(2),
    files: z.array(z.object({ name: z.enum(['libiconv-2.dll', 'libintl-9.dll']), version: z.string().min(1), sha256: Hex64.nullable() })).length(2),
  }).optional(),
  /** What a public release waits for; each is closed by removing it in a reviewed change. */
  openForRelease: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]+$/), what: z.string().min(10) })),
});

export type WindowsRecord = z.infer<typeof RecordSchema>;

export const parseWindowsRecord = (text: string): WindowsRecord => RecordSchema.parse(JSON.parse(text));

/** Why the Microsoft runtime may not go into a package, or nothing. */
export function runtimeProblems(record: WindowsRecord): string[] {
  const r = record.msvcRuntime.redistribution;
  const problems: string[] = [];
  if (!r.ownerLicence) problems.push(`Microsoft limits who may redistribute ${record.msvcRuntime.files.map((f) => f.name).join(' and ')}: ${r.condition} No such licence is on record`);
  if (!r.notice) problems.push('the notice for the Microsoft runtime is not recorded');
  if (r.packageLicence?.startsWith('PENDING_')) problems.push(`the licence of the Microsoft runtime package is not verified yet (${r.packageLicence}): its EULA name and text for ${record.msvcRuntime.source.version} are unconfirmed`);
  if (r.pendingVerification.length > 0) problems.push(`still awaiting verification for the Microsoft runtime: ${r.pendingVerification.join('; ')}`);
  return problems;
}

export interface InstallerRequest {
  unpackedOnly: boolean;
  syntheticTerms: boolean;
  platform: NodeJS.Platform;
  arch: string;
  msvcRuntime: string | undefined;
  /** Refused since ADR 1081: Microsoft's installer is downloaded at install time, never carried. */
  prerequisite?: string | undefined;
  /** The internal test build: an installer for a private check, with no privacy scan. Never publishable. */
  internalTest?: boolean;
}

/**
 * Why an installer may not be asked for, or null. Checked before anything is
 * built. Invented privacy terms clear nothing, so they are for an unpacked
 * verification alone, never for an installer, even an internal one.
 */
export function installerRefusal(record: WindowsRecord, request: InstallerRequest): string | null {
  if (request.internalTest) {
    if (request.unpackedOnly) return '--internal-test makes an installer only; it is not combined with --unpacked-only';
    if (request.syntheticTerms) return '--internal-test and --synthetic-terms cannot be combined';
  }
  if (request.unpackedOnly) return null;
  if (request.syntheticTerms) return '--synthetic-terms clears nothing, so it is for --unpacked-only alone: an installer is made only after the privacy gate ran with the real private terms';
  if (request.platform !== 'win32' || request.arch !== 'x64') return 'the installer is made on Windows x64 only; --unpacked-only does the rest here';
  const runtime = runtimeProblems(record);
  if (runtime.length > 0) return `no installer can be made yet: ${runtime.join('; ')}`;
  if (request.msvcRuntime) return '--msvc-runtime is refused: the local DLL route is closed; the installer runs Microsoft\'s own installer as a prerequisite';
  if (request.prerequisite) return "--prerequisite is refused: setup downloads Microsoft's installer at install time (ADR 1081); the package never carries it";
  return null;
}

/**
 * Why the GNU libraries a build was handed may not go into the package: none recorded, a digest never recorded,
 * a file missing, or bytes other than the recorded ones. Empty means every file is the reviewed build.
 */
export function gnuLibraryProblems(record: WindowsRecord, given: readonly { name: string; sha256: string }[]): string[] {
  const lib = record.gnuLibraries;
  if (!lib) return ['record.json names no GNU libraries'];
  return lib.files.flatMap((f) => {
    if (f.sha256 === null) return [`${f.name}: no digest is recorded yet; two identical clean builds and a reviewed change record it`];
    const have = given.find((g) => g.name === f.name);
    if (!have) return [`${f.name} was not handed to the build`];
    return have.sha256 === f.sha256 ? [] : [`${f.name} is ${have.sha256}, the reviewed build is ${f.sha256}`];
  });
}
