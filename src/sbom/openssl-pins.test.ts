import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OPENSSL_LIBRARY, OpenSslPinsSchema, opensslPinProblems, opensslSourceProblems, type ObservedLibrary, type OpenSslPins } from './openssl-pins';
import { parseThirdPartyIndex } from './third-party';

// The npm package's files (before any signing) and their canonical digests (src/sbom/macho-canonical.ts), both checked on 2026-12-07
// against the arm64 and x64 npm packages and the two built apps, which carry the same bytes outside their signatures.
const SSL_SOURCE = '65d6dfcd0f30fe05aec4893610a170a0597d982a0ab43b2fcd8c120523896fb3';
const CRYPTO_SOURCE = 'b36cffbdfb1f39e596f6f13c1b24c6357678c79e4cb8cb4cbf82878d29fa5bd3';
const SSL_CANON = '767f803de607dec3088b7d870a080619a99bd8ce86e846157774468ba6a03c17';
const CRYPTO_CANON = '41d803176c08aeac675503ebfc904f3b1be8dd206653be4655c1b65f3c998e3e';

const pins: OpenSslPins = {
  note: 'the npm originals and their canonical digests, checked on every build',
  libssl: { file: 'libssl.3.dylib', sourceSha256: SSL_SOURCE, canonicalSha256: SSL_CANON },
  libcrypto: { file: 'libcrypto.3.dylib', sourceSha256: CRYPTO_SOURCE, canonicalSha256: CRYPTO_CANON },
};
const shipped: ObservedLibrary[] = [
  { file: 'libssl.3.dylib', sha256: 'a'.repeat(64), canonical: SSL_CANON },
  { file: 'libcrypto.3.dylib', sha256: 'b'.repeat(64), canonical: CRYPTO_CANON },
];

test('openssl pins: each library present once with its pinned canonical digest, and nothing else OpenSSL ships, is no problem', () => {
  assert.deepEqual(opensslPinProblems(pins, shipped), []);
});

test('openssl pins: a canonical digest that differs (a change outside the signature) refuses the package', () => {
  const changed = [{ file: 'libssl.3.dylib', sha256: 'c'.repeat(64), canonical: 'f'.repeat(64) }, shipped[1]!];
  assert.match(opensslPinProblems(pins, changed).join('|'), /libssl\.3\.dylib differs from the pinned OpenSSL outside its code signature/);
});

test('openssl pins: a library that is not a well-formed universal Mach-O is refused, with the reason', () => {
  const broken = [{ file: 'libssl.3.dylib', sha256: 'c'.repeat(64), canonical: null, refusal: 'trailing bytes follow the last slice' }, shipped[1]!];
  assert.match(opensslPinProblems(pins, broken).join('|'), /libssl\.3\.dylib is not a library this check accepts: trailing bytes follow the last slice/);
});

test('openssl pins: a missing library, or a duplicate copy, each refuses the package', () => {
  assert.match(opensslPinProblems(pins, [shipped[0]!]).join('|'), /libcrypto\.3\.dylib is not in the package/);
  assert.match(opensslPinProblems(pins, [...shipped, shipped[0]!]).join('|'), /libssl\.3\.dylib is in the package 2 times/);
});

test('openssl pins: a second OpenSSL library the review does not name is refused, even a copy of 3.4.1 under another name', () => {
  assert.match(opensslPinProblems(pins, [...shipped, { file: 'libssl.1.1.dylib', sha256: 'e'.repeat(64), canonical: 'e'.repeat(64) }]).join('|'), /does not name ships: libssl\.1\.1\.dylib/);
  assert.match(opensslPinProblems(pins, [...shipped, { file: 'libcrypto.3.4.1.dylib', sha256: 'e'.repeat(64), canonical: null }]).join('|'), /does not name ships: libcrypto\.3\.4\.1\.dylib/);
});

test('openssl source: the npm package files must be the pinned originals, byte for byte', () => {
  const npm: ObservedLibrary[] = [
    { file: 'libssl.3.dylib', sha256: SSL_SOURCE, canonical: SSL_CANON },
    { file: 'libcrypto.3.dylib', sha256: CRYPTO_SOURCE, canonical: CRYPTO_CANON },
  ];
  assert.deepEqual(opensslSourceProblems(pins, npm), []);
  assert.match(opensslSourceProblems(pins, [{ ...npm[0]!, sha256: 'd'.repeat(64) }, npm[1]!]).join('|'), /libssl\.3\.dylib as the npm package ships it is d+.*pins/);
});

test('openssl pins: the file names are the two OpenSSL libraries, and the record parses only with well-formed digests', () => {
  assert.ok(OPENSSL_LIBRARY.test('libssl.3.dylib') && OPENSSL_LIBRARY.test('libcrypto.3.dylib') && !OPENSSL_LIBRARY.test('libpq.5.dylib'));
  assert.throws(() => OpenSslPinsSchema.parse({ ...pins, libssl: { ...pins.libssl, canonicalSha256: 'XYZ' } }));
  assert.throws(() => OpenSslPinsSchema.parse({ ...pins, libssl: { ...pins.libssl, sourceSha256: 'XYZ' } }));
  assert.throws(() => OpenSslPinsSchema.parse({ ...pins, libssl: { file: 'libssl.dylib', sourceSha256: SSL_SOURCE, canonicalSha256: SSL_CANON } }));
  assert.throws(() => OpenSslPinsSchema.parse({ ...pins, libssl: { ...pins.libssl, sha256: SSL_SOURCE } }));
  assert.throws(() => OpenSslPinsSchema.parse({ ...pins, extra: true }));
});

test('openssl pins: the licence record pins the same digests the code does', () => {
  const index = parseThirdPartyIndex(fs.readFileSync(path.resolve(__dirname, '..', '..', 'third-party', 'licenses', 'index.json'), 'utf8'));
  const recorded = index.bindings.postgresBundle.payloadLibraries;
  assert.ok(recorded, 'the record pins the libraries');
  assert.deepEqual(recorded, { note: recorded.note, libssl: pins.libssl, libcrypto: pins.libcrypto });
});
