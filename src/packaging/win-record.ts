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
