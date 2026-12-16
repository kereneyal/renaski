import { z } from 'zod';

/*
 * The two OpenSSL libraries a release ships, pinned twice, in
 * `third-party/licenses/index.json` (`bindings.postgresBundle.payloadLibraries`):
 *
 *   - `sourceSha256`: the digest of the file as the npm package
 *     (`@embedded-postgres/darwin-*`, whose integrity hash package-lock.json pins and
 *     `npmPackages` records) ships it, before the build re-signs anything. Checked
 *     where the package is staged (`opensslSourceProblems`).
 *   - `canonicalSha256`: the canonical digest of the library (src/sbom/macho-canonical.ts),
 *     its bytes with the code signature taken out. Every stage has the same canonical
 *     digest, whatever signature it carries (EDB's, the build's ad-hoc one, a
 *     Developer ID one later), so a change anywhere but the signature is a change of
 *     the library. Checked on every inventory, the built app's and the staged
 *     payload's alike (`opensslPinProblems`).
 *
 * A second OpenSSL library, or a copy of either in another folder, is a problem of
 * its own: the review covers the copies it names, so an unnamed one is not
 * covered by it. Pure.
 */

const Hex = z.string().regex(/^[0-9a-f]{64}$/);

const LibraryPinSchema = z
  .object({
    file: z.string(),
    sourceSha256: Hex,
    canonicalSha256: Hex,
  })
  .strict();

export const OpenSslPinsSchema = z
  .object({
    note: z.string().min(10),
    libssl: LibraryPinSchema.extend({ file: z.literal('libssl.3.dylib') }),
    libcrypto: LibraryPinSchema.extend({ file: z.literal('libcrypto.3.dylib') }),
  })
  .strict();

export type OpenSslPins = z.infer<typeof OpenSslPinsSchema>;

/** One OpenSSL library a folder carries: its name, the digest of its bytes, and its canonical digest (null when it is not a library the check accepts). */
export interface ObservedLibrary {
  file: string;
  sha256: string;
  canonical: string | null;
  /** Why the canonical digest could not be taken, when it could not. */
  refusal?: string;
}

/** The names an OpenSSL library ships under. */
export const OPENSSL_LIBRARY = /^lib(ssl|crypto)[.\d]*\.dylib$/;

function pinsOf(pins: OpenSslPins): { file: string; sourceSha256: string; canonicalSha256: string }[] {
  return [pins.libssl, pins.libcrypto];
}

/**
 * What is wrong between the pinned libraries and the ones a folder carries: each
 * pinned library present once, a well-formed universal Mach-O whose canonical
 * digest is the pinned one (so nothing but its signature differs from the npm
 * original), and no other OpenSSL library. Empty when all hold.
 */
export function opensslPinProblems(pins: OpenSslPins, observed: readonly ObservedLibrary[]): string[] {
  const problems: string[] = [];
  for (const pin of pinsOf(pins)) {
    const copies = observed.filter((o) => o.file === pin.file);
    if (copies.length === 0) {
      problems.push(`${pin.file} is not in the package`);
      continue;
    }
    if (copies.length > 1) {
      problems.push(`${pin.file} is in the package ${copies.length} times`);
      continue;
    }
    const copy = copies[0]!;
    if (copy.canonical === null) problems.push(`${pin.file} is not a library this check accepts: ${copy.refusal ?? 'malformed'}`);
    else if (copy.canonical !== pin.canonicalSha256) {
      problems.push(`${pin.file} differs from the pinned OpenSSL outside its code signature (canonical ${copy.canonical}, pinned ${pin.canonicalSha256})`);
    }
  }
  const pinned = new Set<string>([pins.libssl.file, pins.libcrypto.file]);
  for (const o of observed) if (!pinned.has(o.file)) problems.push(`an OpenSSL library the review does not name ships: ${o.file}`);
  return problems;
}

/**
 * The source check: each pinned library, as the npm package ships it before any
 * signing, is the file the record pins. Used where the package is staged.
 */
export function opensslSourceProblems(pins: OpenSslPins, observed: readonly ObservedLibrary[]): string[] {
  const problems: string[] = [];
  for (const pin of pinsOf(pins)) {
    for (const copy of observed.filter((o) => o.file === pin.file)) {
      if (copy.sha256 !== pin.sourceSha256) problems.push(`${pin.file} as the npm package ships it is ${copy.sha256}, and the record pins ${pin.sourceSha256}`);
    }
  }
  return problems;
}
