import { entitlementProblems } from './policy';
import type { SignatureInfo } from './details';

/*
 * The judgement of a signed package (ADR 1064, P3-M1a). Pure: the facts about
 * each file (what `codesign` verified, what it printed, which entitlements it
 * carries) arrive as data; the verdict is a list of problems, and an empty list
 * is the only pass. Anything not established is a problem: a file whose
 * signature could not be read is unsigned as far as this goes.
 *
 * Two modes. `adhoc` is for engineering builds: every file signed, ad hoc, with
 * the hardened runtime, with only the entitlements the policy gives it. `release`
 * adds what a distributable build needs: a Developer ID Application signature,
 * one Team ID on every file and a secure timestamp, and no ad hoc signature at
 * all, nor the library-validation scaffold.
 */

export interface FileFacts {
  /** Relative to the .app; '' is the app. */
  path: string;
  kind: 'file' | 'bundle';
  /** `codesign --verify --strict` accepted it. */
  verified: boolean;
  /** Why it did not, in the tool's words. */
  verifyError?: string;
  info: SignatureInfo;
  entitlements: readonly string[];
}

export interface VerifyOptions {
  mode: 'adhoc' | 'release';
  /** The Team ID every file must carry (release). */
  team?: string;
  /** Local test scaffolding: the library-validation exception is tolerated (adhoc only). */
  scaffold?: boolean;
}

export function signatureProblems(facts: readonly FileFacts[], options: VerifyOptions): string[] {
  const problems: string[] = [];
  const label = (f: FileFacts): string => f.path || '(app)';
  if (options.mode === 'release' && options.scaffold) problems.push('the library-validation scaffold is for local engineering runs and cannot be used to verify a release');
  const teams = new Set<string>();
  for (const f of facts) {
    if (!f.verified) problems.push(`${label(f)}: the signature does not verify${f.verifyError ? ` (${f.verifyError})` : ''}`);
    if (!f.info.signed) {
      problems.push(`${label(f)}: not signed`);
      continue;
    }
    if (!f.info.hardenedRuntime) problems.push(`${label(f)}: the hardened runtime is not enabled`);
    if (options.mode === 'adhoc' && !f.info.adhoc) problems.push(`${label(f)}: expected an ad hoc signature in an engineering build`);
    if (options.mode === 'release') {
      if (f.info.adhoc) problems.push(`${label(f)}: ad hoc signature in a release`);
      if (!f.info.authorities.some((a) => a.startsWith('Developer ID Application: '))) problems.push(`${label(f)}: not signed with a Developer ID Application certificate`);
      if (!f.info.teamId) problems.push(`${label(f)}: no Team ID`);
      else {
        teams.add(f.info.teamId);
        const named = f.info.authorities.find((a) => a.startsWith('Developer ID Application: '));
        if (named && !named.endsWith(`(${f.info.teamId})`)) problems.push(`${label(f)}: the certificate names a different team than the Team ID the file carries`);
      }
      // A certificate anyone can make with the right name is not Apple's: the chain must end at Apple.
      if (!f.info.authorities.includes('Developer ID Certification Authority') || !f.info.authorities.includes('Apple Root CA')) problems.push(`${label(f)}: the certificate chain does not run through Apple's Developer ID Certification Authority to the Apple Root CA`);
      if (!f.info.timestamp) problems.push(`${label(f)}: no secure timestamp`);
    }
    problems.push(...entitlementProblems(f.path, f.entitlements, { scaffold: options.mode === 'adhoc' && options.scaffold }));
  }
  if (options.mode === 'release') {
    if (teams.size > 1) problems.push(`more than one Team ID is in use: ${[...teams].sort().join(', ')}; library validation needs one`);
    if (options.team && [...teams].some((t) => t !== options.team)) problems.push(`a file carries a Team ID other than ${options.team}`);
    if (options.team === undefined) problems.push('a release is verified against an explicit Team ID (--team)');
    else if (!/^[A-Z0-9]{10}$/.test(options.team)) problems.push('the Team ID given is not ten letters or digits');
  }
  return problems;
}
