import { X509Certificate, createHash } from 'node:crypto';

/*
 * The one place a private term may stand in a Developer ID signed package because of the signature itself (DR-RC1,
 * owner decision of 2026-12-15). Pure.
 *
 * A Developer ID signature embeds its certificate, and the certificate's subject is the holder's name: every signed
 * Mach-O file then carries that name, inside its code signature, as bytes of the certificate. The owner accepted that,
 * for the approved identity only. So the package gate may set aside, for its private-term check alone, the exact bytes
 * of ONE certificate: the approved one, recognised by its full SHA-1, a Developer ID Application certificate issued by
 * Apple's Developer ID Certification Authority, whose subject carries the expected Team ID. And only where those bytes
 * lie wholly inside a Mach-O file's own code-signature data (LC_CODE_SIGNATURE). Nothing else is set aside:
 * - the same name anywhere else in the same file, in any other file, inside an archive, or in a file that is not
 *   Mach-O, still blocks;
 * - another certificate (another identity, another team, a certificate not issued by Apple's CA) is never approved;
 * - the certificate's bytes outside a code-signature range still count;
 * - no term is named here, and no name is whitelisted: what is approved is a certificate, by its digest.
 * Without an approved certificate nothing changes: the gate is as strict as before.
 */

export interface ApprovedSigningCertificate {
  /** The certificate, DER-encoded: public material, never a key. */
  der: Buffer;
  /** Its SHA-1, upper case: the identity the release was signed with. */
  sha1: string;
  teamId: string;
}

export const DEVELOPER_ID_CA = 'Developer ID Certification Authority';
const SHA1 = /^[0-9A-F]{40}$/;
const TEAM = /^[A-Z0-9]{10}$/;

/**
 * The approved certificate, or why these bytes are not it. `expect` comes from the signing run (the identity resolved by
 * SHA-1 and the Team ID checked in full); the bytes come from the signed application's own signature.
 */
export function approvedSigningCertificate(der: Buffer, expect: { sha1: string; teamId: string }): { cert?: ApprovedSigningCertificate; problems: string[] } {
  const problems: string[] = [];
  const sha1 = expect.sha1.trim().toUpperCase();
  const teamId = expect.teamId.trim();
  if (!SHA1.test(sha1)) problems.push('the approved identity is not named by a SHA-1');
  if (!TEAM.test(teamId)) problems.push('the approved Team ID is not ten capital letters or digits');
  // Only a certificate, never a key or a container: DER of one certificate, nothing in PEM or PKCS#12.
  if (der.length === 0 || der[0] !== 0x30) problems.push('the approved certificate is not one DER-encoded certificate');
  if (/-----BEGIN|PRIVATE KEY/.test(der.toString('latin1'))) problems.push('the approved certificate holds text or key material');
  if (problems.length > 0) return { problems };
  if (createHash('sha1').update(der).digest('hex').toUpperCase() !== sha1) return { problems: ['the certificate is not the approved identity (its SHA-1 differs)'] };
  let x: X509Certificate;
  try {
    x = new X509Certificate(der);
  } catch {
    return { problems: ['the certificate cannot be read'] };
  }
  if (x.raw.length !== der.length) problems.push('the bytes hold more than the certificate');
  const field = (dn: string, key: string): string | null => new RegExp(`^${key}=(.*)$`, 'm').exec(dn)?.[1] ?? null;
  const cn = field(x.subject, 'CN') ?? '';
  if (!cn.startsWith('Developer ID Application: ')) problems.push('the certificate is not a Developer ID Application certificate');
  if (!cn.endsWith(`(${teamId})`) || field(x.subject, 'OU') !== teamId) problems.push('the certificate is not for the approved Team ID');
  if (field(x.issuer, 'CN') !== DEVELOPER_ID_CA) problems.push(`the certificate was not issued by the ${DEVELOPER_ID_CA}`);
  return problems.length > 0 ? { problems } : { cert: { der: Buffer.from(der), sha1, teamId }, problems: [] };
}

// --- Mach-O: where the code signature is --------------------------------------------------------------------------

const MH_MAGIC_64 = 0xfeedfacf;
const MH_MAGIC = 0xfeedface;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_CODE_SIGNATURE = 0x1d;

/** The code-signature data of one thin Mach-O image starting at `base`, as [start, end) in the file. */
function thinRanges(data: Buffer, base: number, out: [number, number][]): void {
  if (base + 28 > data.length) return;
  const magic = data.readUInt32LE(base);
  if (magic !== MH_MAGIC_64 && magic !== MH_MAGIC) return;
  const ncmds = data.readUInt32LE(base + 16);
  const sizeofcmds = data.readUInt32LE(base + 20);
  let at = base + (magic === MH_MAGIC_64 ? 32 : 28);
  const end = at + sizeofcmds;
  if (end > data.length) return;
  for (let i = 0; i < ncmds && at + 8 <= end; i++) {
    const cmd = data.readUInt32LE(at);
    const size = data.readUInt32LE(at + 4);
    if (size < 8 || at + size > end) return;
    if (cmd === LC_CODE_SIGNATURE && size >= 16) {
      const off = data.readUInt32LE(at + 8);
      const len = data.readUInt32LE(at + 12);
      const start = base + off;
      if (len > 0 && start + len <= data.length) out.push([start, start + len]);
    }
    at += size;
  }
}

/** Every code-signature range of a Mach-O file (thin, or each slice of a universal one). None for anything else. */
export function codeSignatureRanges(data: Buffer): [number, number][] {
  const out: [number, number][] = [];
  if (data.length < 8) return out;
  const be = data.readUInt32BE(0);
  if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
    const n = data.readUInt32BE(4);
    const entry = be === FAT_MAGIC ? 20 : 32;
    if (n > 64 || 8 + n * entry > data.length) return out;
    for (let i = 0; i < n; i++) {
      const e = 8 + i * entry;
      const offset = be === FAT_MAGIC ? data.readUInt32BE(e + 8) : Number(data.readBigUInt64BE(e + 8));
      thinRanges(data, offset, out);
    }
    return out;
  }
  thinRanges(data, 0, out);
  return out;
}

/**
 * The file with every copy of the approved certificate that lies wholly inside one of its code-signature ranges set to
 * zero bytes, for the private-term check only, and how many copies were set aside. A copy anywhere else is left as it is.
 */
export function withoutApprovedCertificate(data: Buffer, cert: ApprovedSigningCertificate): { data: Buffer; copies: number } {
  const ranges = codeSignatureRanges(data);
  if (ranges.length === 0 || cert.der.length === 0) return { data, copies: 0 };
  let masked: Buffer | undefined;
  let copies = 0;
  for (let p = data.indexOf(cert.der); p >= 0; p = data.indexOf(cert.der, p + 1)) {
    const end = p + cert.der.length;
    if (!ranges.some(([a, b]) => p >= a && end <= b)) continue;
    masked ??= Buffer.from(data);
    masked.fill(0, p, end);
    copies++;
  }
  return { data: masked ?? data, copies };
}
