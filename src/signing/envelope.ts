import crypto from 'node:crypto';
import { scanText as termFindings } from '../privacy/guard';
import { scanText as credentialFindings } from '../secret-scan';

/*
 * The signing envelope of a built Renaski.app (ADR 1064, F7, DR-F7-T1): what every signed piece is, written so that two
 * captures of the same app compare field by field. Per piece: identifier, signature type, the Team ID (redacted), the
 * code-directory flags by name, the hardened runtime, the entitlements, the library-validation state that follows from
 * them, the architectures, the designated requirement (redacted), the CDHash, and a digest of the content that does
 * not include the signature itself. For the app: the bundle identifier, the main program's architectures, whether
 * `codesign --verify --strict --deep` accepts it, the leaf-first signing order (src/signing/plan.ts), and a digest of
 * every other file.
 *
 * Pure. `src/signing/envelope-io.ts` reads a real app into this shape; `compareEnvelopes` says what a replacement and
 * re-signing changed, and refuses anything it was not allowed to change. Nothing here signs or reads a keychain.
 */

export const ENVELOPE_FORMAT = 'renaski-signing-envelope/2';

export type SignatureType = 'adhoc' | 'developer-id' | 'other' | 'unsigned';
export type LibraryValidation = 'enforced' | 'disabled-by-entitlement' | 'not-enforced' | 'unsigned';
export const DISABLE_LIBRARY_VALIDATION_KEY = 'com.apple.security.cs.disable-library-validation';

export interface EnvelopeComponent {
  /** Relative to the app; '' is the app itself. */
  path: string;
  kind: 'file' | 'bundle';
  signed: boolean;
  signatureType: SignatureType;
  identifier: string | null;
  /** Redacted, for reading only: the first two characters and eight stars, or null when the signature has none. Never compared. */
  teamId: string | null;
  /**
   * SHA-256 of the full, canonical Team ID (`teamIdDigest`), or null when the signature has none. Every decision about
   * the signer compares this: two Team IDs that redact alike (same first characters) have different digests.
   */
  teamIdSha256: string | null;
  /** The code directory's flags, by name, sorted. */
  flags: string[];
  hardenedRuntime: boolean;
  /** The entitlement keys granted, sorted. */
  entitlements: string[];
  libraryValidation: LibraryValidation;
  /** The Mach-O slices (a bundle: none of its own). */
  architectures: string[];
  /** Redacted: hashes, Team IDs and certificate names are replaced by placeholders. */
  designatedRequirement: string | null;
  cdhash: string | null;
  /** SHA-256 of the content without its signature (a Mach-O file), or of every file inside (a bundle). */
  contentDigest: string;
}

export interface Envelope {
  format: typeof ENVELOPE_FORMAT;
  /** The bundle folder's name only, never a path. */
  app: string;
  bundleId: string;
  architectures: string[];
  verify: { strictDeep: boolean; error: string | null };
  signingOrder: string[];
  components: EnvelopeComponent[];
  /** Every file that is not code and not a signature resource, by relative path, with its SHA-256. */
  resources: Record<string, string>;
}

// --- reading what codesign prints ---------------------------------------------------------------------------------

const FLAG_NAMES: readonly [number, string][] = [
  [0x1, 'host'],
  [0x2, 'adhoc'],
  [0x4, 'get-task-allow'],
  [0x8, 'installer'],
  [0x100, 'hard'],
  [0x200, 'kill'],
  [0x400, 'expires'],
  [0x800, 'restrict'],
  [0x1000, 'enforcement'],
  [0x2000, 'library-validation'],
  [0x10000, 'runtime'],
  [0x20000, 'linker-signed'],
];

/** The flag bits of a code directory, by name; a bit with no name is written in hex. */
export function flagNames(flags: number | null): string[] {
  if (flags === null) return [];
  const out: string[] = [];
  let rest = flags;
  for (const [bit, name] of FLAG_NAMES) {
    if ((flags & bit) !== 0) out.push(name);
    rest &= ~bit;
  }
  for (let bit = 1; bit !== 0 && bit <= rest; bit <<= 1) if ((rest & bit) !== 0) out.push(`0x${bit.toString(16)}`);
  return out.sort();
}

export function libraryValidationOf(signed: boolean, flags: readonly string[], entitlements: readonly string[]): LibraryValidation {
  if (!signed) return 'unsigned';
  if (entitlements.includes(DISABLE_LIBRARY_VALIDATION_KEY)) return 'disabled-by-entitlement';
  return flags.includes('runtime') || flags.includes('library-validation') ? 'enforced' : 'not-enforced';
}

export function signatureTypeOf(signed: boolean, adhoc: boolean, authorities: readonly string[]): SignatureType {
  if (!signed) return 'unsigned';
  if (adhoc) return 'adhoc';
  return authorities[0]?.startsWith('Developer ID Application: ') ? 'developer-id' : 'other';
}

/** The digest of a full Team ID that envelopes carry and compare: one Team ID, one digest; null stays null. */
export function teamIdDigest(teamId: string | null): string | null {
  return teamId === null ? null : crypto.createHash('sha256').update(`renaski-team-id/1\0${teamId}`).digest('hex');
}

export function redactTeamId(teamId: string | null): string | null {
  return teamId ? `${teamId.slice(0, 2)}********` : null;
}

/** A designated requirement with its hashes, Team IDs and certificate names replaced, so it can be written and compared. */
export function redactRequirement(dr: string | null): string | null {
  if (dr === null) return null;
  return dr
    .replace(/H"[0-9a-fA-F]+"/g, 'H"<hash>"')
    .replace(/(subject\.OU\]\s*=\s*)("?)[A-Z0-9]{10}\2/g, '$1<team>')
    .replace(/(subject\.(?:CN|O)\]\s*=\s*)"[^"]*"/g, '$1"<name>"')
    .replace(/"(Developer ID Application|Apple Development|Apple Distribution): [^"]*"/g, '"$1: <name>"')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- content without the signature ----------------------------------------------------------------------------------

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;

/**
 * One thin 64-bit Mach-O with every byte a signature writes made neutral: the load-command count and size, the
 * LC_CODE_SIGNATURE command, the __LINKEDIT segment's sizes, and the signature blob with the zero padding before it.
 * Two signatures of the same code, or the code unsigned, give the same bytes. Anything else is returned as it is.
 */
function withoutSignature(slice: Buffer): Buffer {
  if (slice.length < 32 || slice.readUInt32LE(0) !== MH_MAGIC_64) return slice;
  const c = Buffer.from(slice);
  const ncmds = c.readUInt32LE(16);
  const sizeofcmds = c.readUInt32LE(20);
  let end = c.length;
  let off = 32;
  for (let i = 0; i < ncmds && off + 8 <= Math.min(32 + sizeofcmds, c.length); i++) {
    const cmd = c.readUInt32LE(off);
    const size = c.readUInt32LE(off + 4);
    if (size < 8 || off + size > c.length) break;
    if (cmd === LC_CODE_SIGNATURE && size >= 16) {
      const dataoff = c.readUInt32LE(off + 8);
      if (dataoff > 0 && dataoff <= c.length) end = dataoff;
      c.fill(0, off, off + size);
    } else if (cmd === LC_SEGMENT_64 && size >= 56 && c.toString('latin1', off + 8, off + 24).replace(/\0+$/, '') === '__LINKEDIT') {
      c.fill(0, off + 32, off + 40);
      c.fill(0, off + 48, off + 56);
    }
    off += size;
  }
  c.fill(0, 16, 24);
  let e = end;
  while (e > 0 && c[e - 1] === 0) e--;
  return c.subarray(0, e);
}

const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');

/** SHA-256 of a Mach-O file's code without its signature; each slice of a universal file on its own, by architecture. */
export function canonicalMachODigest(buf: Buffer): string {
  const magic = buf.length >= 8 ? buf.readUInt32BE(0) : 0;
  if (magic === FAT_MAGIC || magic === FAT_MAGIC_64) {
    const n = buf.readUInt32BE(4);
    const width = magic === FAT_MAGIC_64 ? 32 : 20;
    const lines: string[] = [];
    for (let i = 0; i < n; i++) {
      const b = 8 + i * width;
      if (b + width > buf.length) return sha(Buffer.concat([Buffer.from('raw\n'), buf]));
      const cpu = buf.readUInt32BE(b);
      const sub = buf.readUInt32BE(b + 4);
      const offset = magic === FAT_MAGIC_64 ? Number(buf.readBigUInt64BE(b + 8)) : buf.readUInt32BE(b + 8);
      const size = magic === FAT_MAGIC_64 ? Number(buf.readBigUInt64BE(b + 16)) : buf.readUInt32BE(b + 12);
      if (offset + size > buf.length) return sha(Buffer.concat([Buffer.from('raw\n'), buf]));
      lines.push(`${cpu}:${sub}:${sha(withoutSignature(buf.subarray(offset, offset + size)))}`);
    }
    return sha(`fat\n${lines.join('\n')}\n`);
  }
  return sha(Buffer.concat([Buffer.from('thin\n'), withoutSignature(buf)]));
}

/** A file a signature writes (a bundle's CodeResources): not content, and left out of every content digest. */
export function isSignatureResource(rel: string): boolean {
  return /(^|\/)_CodeSignature\//.test(rel) || /(^|\/)CodeResources$/.test(rel);
}

/** The digest of a bundle: every file inside it (code without signatures, other files as they are), in path order. */
export function bundleDigest(bundle: string, fileDigests: ReadonlyMap<string, string>): string {
  const prefix = bundle === '' ? '' : `${bundle}/`;
  const lines = [...fileDigests.entries()]
    .filter(([p]) => p.startsWith(prefix) && !isSignatureResource(p))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([p, d]) => `${p.slice(prefix.length)}\0${d}`);
  return sha(lines.join('\n'));
}

// --- the shape ----------------------------------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isNullableString = (v: unknown): boolean => v === null || typeof v === 'string';

/** Every field the envelope must have, with its type. Empty means it is whole. */
export function envelopeProblems(e: unknown): string[] {
  if (!e || typeof e !== 'object') return ['the envelope is not an object'];
  const v = e as Record<string, unknown>;
  const out: string[] = [];
  if (v.format !== ENVELOPE_FORMAT) out.push(`format is not ${ENVELOPE_FORMAT}`);
  if (typeof v.app !== 'string' || !v.app.endsWith('.app') || v.app.includes('/')) out.push('app must be the bundle folder name');
  if (typeof v.bundleId !== 'string' || v.bundleId === '') out.push('bundleId is missing');
  if (!isStrings(v.architectures) || v.architectures.length === 0) out.push('architectures are missing');
  const verify = v.verify as Record<string, unknown> | undefined;
  if (!verify || typeof verify.strictDeep !== 'boolean' || !isNullableString(verify.error)) out.push('verify.strictDeep/verify.error are missing');
  if (!isStrings(v.signingOrder) || v.signingOrder.length === 0 || v.signingOrder.at(-1) !== '') out.push('signingOrder is missing or does not end with the app');
  if (!v.resources || typeof v.resources !== 'object' || !Object.values(v.resources).every((d) => typeof d === 'string' && HEX64.test(d))) out.push('resources are missing or not digests');
  if (!Array.isArray(v.components) || v.components.length === 0) return [...out, 'components are missing'];
  v.components.forEach((raw, i) => {
    const c = raw as Record<string, unknown>;
    const at = `components[${i}] (${typeof c?.path === 'string' ? c.path || 'the app' : '?'})`;
    if (!c || typeof c !== 'object') return void out.push(`${at} is not an object`);
    if (typeof c.path !== 'string') out.push(`${at}: path is missing`);
    if (c.kind !== 'file' && c.kind !== 'bundle') out.push(`${at}: kind is missing`);
    if (typeof c.signed !== 'boolean') out.push(`${at}: signed is missing`);
    if (!['adhoc', 'developer-id', 'other', 'unsigned'].includes(c.signatureType as string)) out.push(`${at}: signatureType is missing`);
    if (!isNullableString(c.identifier) || (c.signed === true && typeof c.identifier !== 'string')) out.push(`${at}: identifier is missing`);
    if (!(c.teamId === null || (typeof c.teamId === 'string' && /^[A-Z0-9]{2}\*{8}$/.test(c.teamId)))) out.push(`${at}: teamId is missing or not redacted`);
    if (!(c.teamIdSha256 === null || (typeof c.teamIdSha256 === 'string' && /^[0-9a-f]{64}$/.test(c.teamIdSha256)))) out.push(`${at}: teamIdSha256 is missing`);
    else if ((c.teamId === null) !== (c.teamIdSha256 === null)) out.push(`${at}: teamId and teamIdSha256 disagree on whether there is a Team ID`);
    if (!isStrings(c.flags)) out.push(`${at}: flags are missing`);
    if (typeof c.hardenedRuntime !== 'boolean') out.push(`${at}: hardenedRuntime is missing`);
    if (!isStrings(c.entitlements)) out.push(`${at}: entitlements are missing`);
    if (!['enforced', 'disabled-by-entitlement', 'not-enforced', 'unsigned'].includes(c.libraryValidation as string)) out.push(`${at}: libraryValidation is missing`);
    if (!isStrings(c.architectures) || (c.kind === 'file' && c.architectures.length === 0)) out.push(`${at}: architectures are missing`);
    if (!isNullableString(c.designatedRequirement) || (c.signed === true && typeof c.designatedRequirement !== 'string')) out.push(`${at}: designatedRequirement is missing`);
    if (!(c.cdhash === null || (typeof c.cdhash === 'string' && /^[0-9a-f]{40,64}$/.test(c.cdhash))) || (c.signed === true && c.cdhash === null)) out.push(`${at}: cdhash is missing`);
    if (typeof c.contentDigest !== 'string' || !HEX64.test(c.contentDigest)) out.push(`${at}: contentDigest is missing`);
  });
  if (isStrings(v.signingOrder) && v.components.map((c) => (c as { path?: unknown }).path).join('\n') !== v.signingOrder.join('\n')) out.push('components are not in the signing order');
  return out;
}

/** What a written envelope must never hold: a personal path, a certificate's name, a full Team ID. Empty means none. */
export function redactionLeaks(text: string): string[] {
  const out: string[] = [];
  if (/\/Users\/|\/home\/|\/private\/|\/var\/folders\/|\/Volumes\//.test(text)) out.push('an absolute path');
  if (/Authority=|TeamIdentifier=/.test(text)) out.push('a raw codesign line');
  if (/(Developer ID Application|Apple Development|Apple Distribution): (?!<name>)/.test(text)) out.push("a certificate holder's name");
  if (/subject\.OU\]\s*=\s*"?[A-Z0-9]{10}/.test(text)) out.push('a Team ID in a requirement');
  if (/"teamId":\s*"(?![A-Z0-9]{2}\*{8}")/.test(text)) out.push('an unredacted Team ID');
  return out;
}

/**
 * What a written report or envelope must never hold (DR-F7 evidence): everything `redactionLeaks` refuses, any
 * credential shape the repository's secret scan knows (private keys among them), a certificate or PKCS#12 block, an
 * Apple app-specific password, a secret-named variable with a value, any of the person's private terms, and any of the
 * signing values a Developer ID run was given. Each is named by kind (a term or a value by its number), never by its
 * value. Empty means none.
 */
export function evidenceLeaks(text: string, privateTerms: readonly string[], signingValues: readonly string[] = []): string[] {
  const out = [...redactionLeaks(text)];
  // The values a Developer ID run was given (the identity's SHA-1, the full Team ID, the certificate's name): never in evidence.
  const lower = text.toLowerCase();
  signingValues.forEach((v, i) => {
    if (v.trim().length >= 6 && lower.includes(v.trim().toLowerCase())) out.push(`a signing identity value (#${i + 1})`);
  });
  for (const kind of new Set(credentialFindings('evidence', text).map((f) => f.kind))) out.push(`a credential (${kind})`);
  if (/-----BEGIN (?:CERTIFICATE|PKCS12|ENCRYPTED PRIVATE KEY|PRIVATE KEY)-----/.test(text)) out.push('a certificate or key block');
  if (/(?<![a-z-])[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}(?![a-z-])/.test(text)) out.push('an app-specific password shape');
  if (/\b[A-Z][A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|PRIVATE_KEY|API_KEY)\b\s*[=:]\s*\S/.test(text)) out.push('a secret variable with a value');
  for (const n of new Set(termFindings(text, privateTerms).map((f) => f.termNumber))) out.push(`private term #${n}`);
  return out;
}

// --- comparing two captures ---------------------------------------------------------------------------------------

export interface EnvelopeAllowance {
  /** The files whose content may change (the replaced library). */
  replaced: readonly string[];
  /** The pieces that were re-signed (a framework may be named by `X.framework/Versions/A`). */
  resigned: readonly string[];
  /** The re-signing was ad hoc: every re-signed piece must now be ad hoc, with no Team ID. */
  expectAdhoc: boolean;
  /**
   * The re-signing was with a Developer ID (F7 Phase B test copy): every re-signed piece must now be a Developer ID
   * signature whose full Team ID has this digest (`teamIdDigest`). Not with `expectAdhoc`.
   */
  expectTeamIdSha256?: string;
}

export interface EnvelopeComparison {
  ok: boolean;
  problems: string[];
  lostEntitlements: { path: string; entitlements: string[] }[];
  lostHardenedRuntime: string[];
  /** Pieces whose content changed (each must be allowed). */
  changedContent: string[];
  /** Pieces whose signature (CDHash) changed. */
  changedSignatures: string[];
}

/** `X.framework/Versions/A` and `X.framework` are signed as one. */
export function componentPath(rel: string): string {
  return rel.replace(/(\.framework)\/Versions\/[^/]+$/, '$1');
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.join('\n') === b.join('\n');
const SIGNATURE_KIND_FLAGS = new Set(['adhoc', 'linker-signed']);

/** Everything that changed between two captures that the allowance does not cover. */
export function compareEnvelopes(before: Envelope, after: Envelope, allow: EnvelopeAllowance): EnvelopeComparison {
  const problems: string[] = [];
  if (allow.expectAdhoc && allow.expectTeamIdSha256 !== undefined) problems.push('the re-signing cannot be both ad hoc and by a Developer ID team');
  if (allow.expectTeamIdSha256 !== undefined && !/^[0-9a-f]{64}$/.test(allow.expectTeamIdSha256)) problems.push('the expected Team ID digest is not a digest');
  const lostEntitlements: EnvelopeComparison['lostEntitlements'] = [];
  const lostHardenedRuntime: string[] = [];
  const changedContent: string[] = [];
  const changedSignatures: string[] = [];
  const replaced = new Set(allow.replaced.map(componentPath));
  const resigned = new Set(allow.resigned.map(componentPath));
  const name = (p: string): string => p || 'the app';

  if (before.bundleId !== after.bundleId) problems.push(`the bundle identifier changed from ${before.bundleId} to ${after.bundleId}`);
  if (!sameList(before.architectures, after.architectures)) problems.push(`the app's architectures changed from ${before.architectures.join('+')} to ${after.architectures.join('+')}`);
  if (!before.verify.strictDeep) problems.push(`the baseline did not verify (codesign --verify --strict --deep): ${before.verify.error ?? 'unknown'}`);
  if (!after.verify.strictDeep) problems.push(`codesign --verify --strict --deep refuses the app afterwards: ${after.verify.error ?? 'unknown'}`);

  const afterBy = new Map(after.components.map((c) => [c.path, c]));
  const beforeBy = new Map(before.components.map((c) => [c.path, c]));
  for (const p of replaced) if (!beforeBy.has(p)) problems.push(`${name(p)} is in the replacement list but is not a piece of the app`);
  for (const p of resigned) if (!beforeBy.has(p)) problems.push(`${name(p)} is in the re-signing list but is not a piece of the app`);
  // A bundle's signature lives in its main program: that file's CDHash follows the bundle's.
  const resignedCdhashes = new Set(after.components.filter((c) => resigned.has(c.path) && c.kind === 'bundle').map((c) => c.cdhash));
  const containsReplaced = (bundle: string): boolean => [...replaced].some((r) => bundle === '' || r.startsWith(`${bundle}/`));

  for (const b of before.components) {
    const a = afterBy.get(b.path);
    const n = name(b.path);
    if (!a) {
      problems.push(`${n} is missing afterwards`);
      continue;
    }
    const isResigned = resigned.has(b.path) || (a.cdhash !== null && resignedCdhashes.has(a.cdhash));
    if (b.signed && !a.signed) problems.push(`${n} was signed and is not any more: an inner signature is missing`);
    if (b.identifier !== a.identifier && !replaced.has(b.path)) problems.push(`${n}: the identifier changed from ${b.identifier} to ${a.identifier}`);
    const lost = b.entitlements.filter((e) => !a.entitlements.includes(e));
    const gained = a.entitlements.filter((e) => !b.entitlements.includes(e));
    if (lost.length > 0) {
      lostEntitlements.push({ path: b.path, entitlements: lost });
      problems.push(`${n} lost entitlements: ${lost.join(', ')}`);
    }
    if (gained.length > 0) problems.push(`${n} gained entitlements: ${gained.join(', ')}`);
    if (b.hardenedRuntime && !a.hardenedRuntime) {
      lostHardenedRuntime.push(b.path);
      problems.push(`${n} lost the hardened runtime`);
    }
    if (!b.hardenedRuntime && a.hardenedRuntime) problems.push(`${n} gained the hardened runtime`);
    const flagsB = b.flags.filter((f) => !SIGNATURE_KIND_FLAGS.has(f));
    const flagsA = a.flags.filter((f) => !SIGNATURE_KIND_FLAGS.has(f));
    if (!sameList(flagsB, flagsA)) problems.push(`${n}: the flags changed from ${flagsB.join(',') || 'none'} to ${flagsA.join(',') || 'none'}`);
    if (b.libraryValidation !== a.libraryValidation) problems.push(`${n}: library validation changed from ${b.libraryValidation} to ${a.libraryValidation}`);
    if (!sameList(b.architectures, a.architectures)) problems.push(`${n}: the architectures changed from ${b.architectures.join('+')} to ${a.architectures.join('+')}`);
    if (b.cdhash !== a.cdhash) {
      changedSignatures.push(b.path);
      if (!isResigned) problems.push(`${n}: its signature changed, but it is not in the re-signing list`);
    }
    // The signer is compared by the full Team ID's digest, never by the redacted form shown to a reader.
    if (isResigned && b.cdhash !== a.cdhash && allow.expectAdhoc && (a.signatureType !== 'adhoc' || a.teamIdSha256 !== null)) problems.push(`${n} was re-signed with a signature that is not ad hoc`);
    if (isResigned && b.cdhash !== a.cdhash && allow.expectTeamIdSha256 !== undefined && (a.signatureType !== 'developer-id' || a.teamIdSha256 !== allow.expectTeamIdSha256)) problems.push(`${n} was re-signed by another signer than the expected Developer ID team`);
    if (!isResigned && (b.signatureType !== a.signatureType || b.teamIdSha256 !== a.teamIdSha256)) problems.push(`${n}: the signer changed, but it is not in the re-signing list`);
    if (b.designatedRequirement !== a.designatedRequirement && b.signatureType === a.signatureType) problems.push(`${n}: the designated requirement changed`);
    if (b.contentDigest !== a.contentDigest) {
      changedContent.push(b.path);
      const allowed = b.kind === 'file' ? replaced.has(b.path) : containsReplaced(b.path);
      if (!allowed) problems.push(`${n}: its content changed, and it is not in the replacement list`);
    }
  }
  for (const a of after.components) if (!beforeBy.has(a.path)) problems.push(`${name(a.path)} appeared afterwards`);
  for (const [p, d] of Object.entries(before.resources)) {
    if (!(p in after.resources)) problems.push(`${p} is missing afterwards`);
    else if (after.resources[p] !== d && !replaced.has(p)) {
      changedContent.push(p);
      problems.push(`${p}: its content changed, and it is not in the replacement list`);
    }
  }
  for (const p of Object.keys(after.resources)) if (!(p in before.resources)) problems.push(`${p} appeared afterwards`);
  return { ok: problems.length === 0, problems, lostEntitlements, lostHardenedRuntime, changedContent, changedSignatures };
}
