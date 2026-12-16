import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { parseIdentityListing, type CertificateFacts, type ListedIdentity } from './devid-test-copy';

/*
 * What the keychain says publicly about code-signing identities, for the F7 Phase B test copy
 * (src/signing/devid-test-copy.ts). Only two read-only `security` subcommands are run: `find-identity -v -p codesigning`
 * (the valid identities' SHA-1s and names) and `find-certificate -a -Z -p` (the certificates themselves, public). No
 * private key is read, exported or used here, no keychain is unlocked or changed, and nothing is printed or written:
 * the certificate is parsed in memory and only the facts the resolution needs are returned.
 */

export function readIdentityListing(): ListedIdentity[] {
  const r = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  return r.status === 0 ? parseIdentityListing(r.stdout ?? '') : [];
}

/** The certificates in the keychain search list whose SHA-1 is this one, as facts. */
export function readCertificates(sha1: string, now = new Date()): CertificateFacts[] {
  const r = spawnSync('security', ['find-certificate', '-a', '-Z', '-p'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? parseCertificates(r.stdout ?? '', sha1, now) : [];
}

/** The certificates of `find-certificate -a -Z -p` output whose SHA-1 is this one, as facts; parsed in memory only. */
export function parseCertificates(text: string, sha1: string, now = new Date()): CertificateFacts[] {
  const want = sha1.toUpperCase();
  const out: CertificateFacts[] = [];
  // Each certificate's hashes come before its PEM block: a chunk ending at an END line holds one of each.
  for (const chunk of text.split('-----END CERTIFICATE-----')) {
    if (/^SHA-1 hash: ([0-9A-F]{40})$/m.exec(chunk)?.[1] !== want) continue;
    const begin = chunk.indexOf('-----BEGIN CERTIFICATE-----');
    if (begin < 0) continue;
    const pem = `${chunk.slice(begin)}-----END CERTIFICATE-----`;
    try {
      const x = new X509Certificate(pem);
      // The keychain's hash is checked against the certificate's own fingerprint.
      if (x.fingerprint.replace(/:/g, '').toUpperCase() !== want) continue;
      const field = (dn: string, key: string): string | null => new RegExp(`^${key}=(.*)$`, 'm').exec(dn)?.[1] ?? null;
      out.push({
        sha1: want,
        subjectCN: field(x.subject, 'CN'),
        subjectOU: field(x.subject, 'OU'),
        issuerCN: field(x.issuer, 'CN'),
        validNow: new Date(x.validFrom) <= now && now <= new Date(x.validTo),
      });
    } catch {
      // A certificate that cannot be parsed is not a fact: it is left out, and the resolution then refuses.
    }
  }
  return out;
}
