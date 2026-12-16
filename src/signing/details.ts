/*
 * What `codesign` says about a signed file (ADR 1064, P3-M1a). Pure: the text
 * `codesign -dvv` prints and the plist `codesign -d --entitlements -` prints
 * are parsed here so the policy checks can be tested on recorded output. A text
 * that cannot be read is "unsigned", never a guess.
 */

export interface SignatureInfo {
  /** The text was a signature's description at all. */
  signed: boolean;
  identifier: string | null;
  /** The code directory's flag bits (0x10000 is the hardened runtime, 0x2 ad hoc, 0x2000 library validation), or null. */
  flags: number | null;
  adhoc: boolean;
  hardenedRuntime: boolean;
  teamId: string | null;
  authorities: string[];
  /** A secure timestamp is part of the signature. */
  timestamp: boolean;
}

const EMPTY: SignatureInfo = { signed: false, identifier: null, flags: null, adhoc: false, hardenedRuntime: false, teamId: null, authorities: [], timestamp: false };

export function parseCodesignDetails(text: string): SignatureInfo {
  if (/code object is not signed at all|is not signed at all/i.test(text)) return EMPTY;
  const dir = /CodeDirectory v=[0-9a-f]+ size=\d+ flags=0x([0-9a-f]+)/i.exec(text);
  if (!dir) return EMPTY;
  const flags = parseInt(dir[1]!, 16);
  const team = /^TeamIdentifier=(.+)$/m.exec(text)?.[1]?.trim() ?? null;
  return {
    signed: true,
    identifier: /^Identifier=(.+)$/m.exec(text)?.[1]?.trim() ?? null,
    flags,
    adhoc: (flags & 0x2) !== 0 || /^Signature=adhoc$/m.test(text),
    hardenedRuntime: (flags & 0x10000) !== 0,
    teamId: team && team !== 'not set' ? team : null,
    authorities: [...text.matchAll(/^Authority=(.+)$/gm)].map((m) => m[1]!.trim()),
    timestamp: /^Timestamp=/m.test(text),
  };
}

/** The entitlement keys an entitlements plist grants (value true), sorted. A key whose value is not true grants nothing. */
export function parseEntitlements(plist: string): string[] {
  const keys: string[] = [];
  // Newer codesign prints a DER dump ("[Dict]", "[Key] name", "[Value]", "[Bool] true") unless asked for XML; both are read.
  if (plist.includes('[Dict]')) {
    const lines = plist.split('\n').map((l) => l.trim());
    lines.forEach((l, i) => {
      if (!l.startsWith('[Key] ')) return;
      const value = lines.slice(i + 1).find((x) => x && x !== '[Value]');
      if (value !== '[Bool] false') keys.push(l.slice(6));
    });
    return [...new Set(keys)].sort();
  }
  for (const m of plist.matchAll(/<key>([^<]+)<\/key>\s*<(true|false)\s*\/>/g)) if (m[2] === 'true') keys.push(m[1]!);
  // Anything that is not a plain true/false value (a string, an array) is still a grant: it is listed too.
  for (const m of plist.matchAll(/<key>([^<]+)<\/key>\s*<(string|array|dict|integer)/g)) keys.push(m[1]!);
  return [...new Set(keys)].sort();
}

/** Whether a signature is a Developer ID one: nothing may re-sign such a package with an ad hoc signature. */
export function isDeveloperIdSigned(info: SignatureInfo): boolean {
  return info.signed && !info.adhoc && info.authorities.some((a) => a.startsWith('Developer ID Application: '));
}
