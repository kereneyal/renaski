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
  electron: z.object({ version: z.string(), url: z.string().url(), zipSha256: Hex64 }),
  ffmpeg: z.object({ url: z.string().url(), zipSha256: Hex64, dllSha256: Hex64, codecs: z.string().min(10) }),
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

/** Holds runtime files to the record: exactly these, byte for byte. */
export function runtimeFileProblems(record: WindowsRecord, files: readonly { name: string; sha256: string; machine: string | null; signed: boolean }[]): string[] {
  const problems: string[] = [];
  for (const want of record.msvcRuntime.files) {
    const have = files.find((f) => f.name.toLowerCase() === want.name);
    if (!have) problems.push(`${want.name} is missing`);
    else if (have.sha256 !== want.sha256) problems.push(`${want.name} is not the recorded ${want.version}`);
    else if (have.machine !== 'x64' || !have.signed) problems.push(`${want.name} is not a signed x64 library`);
  }
  for (const f of files) if (!record.msvcRuntime.files.some((w) => w.name === f.name.toLowerCase())) problems.push(`${f.name} is not a recorded runtime file`);
  return problems;
}

export interface InstallerRequest {
  unpackedOnly: boolean;
  syntheticTerms: boolean;
  platform: NodeJS.Platform;
  arch: string;
  msvcRuntime: string | undefined;
  /** The verified vc_redist.x64.exe to run as the Microsoft prerequisite. */
  prerequisite?: string | undefined;
}

/**
 * Why an installer may not be asked for, or null. Checked before anything is
 * built. Invented privacy terms clear nothing, so they are for an unpacked
 * verification alone, never for an installer, even an internal one.
 */
export function installerRefusal(record: WindowsRecord, request: InstallerRequest): string | null {
  if (request.unpackedOnly) return null;
  if (request.syntheticTerms) return '--synthetic-terms clears nothing, so it is for --unpacked-only alone: an installer is made only after the privacy gate ran with the real private terms';
  if (request.platform !== 'win32' || request.arch !== 'x64') return 'the installer is made on Windows x64 only; --unpacked-only does the rest here';
  const runtime = runtimeProblems(record);
  if (runtime.length > 0) return `no installer can be made yet: ${runtime.join('; ')}`;
  if (request.msvcRuntime) return '--msvc-runtime is refused: the local DLL route is closed; the installer runs Microsoft\'s own installer as a prerequisite';
  if (!request.prerequisite) return '--prerequisite must name the verified vc_redist.x64.exe';
  return null;
}
