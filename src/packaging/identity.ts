/*
 * The application identity as a record the build reads (ADR 1064, P3-M1a). Pure.
 * `desktop/identity.json` holds the identifier in force and, apart from it, the
 * one the owner may propose; nothing is assumed about a domain. A release build
 * needs status "final", which is not `local.`, on one of the two bases
 * docs/desktop-release/identity.md accepts: a reverse-DNS name under a domain the
 * OWNER has declared they hold, or the fallback that section 5 there names, an
 * `io.github.<account>.` name under a GitHub account the owner has declared they
 * control, approved by the owner. The second is never recorded as a domain: its
 * record says the account, and claiming a domain beside it is refused. Until a
 * final identity is set the local-QA identifier stays, and
 * the data folders and Keychain services are named here so a change of identifier
 * can never be a change of either (a data folder or a Keychain service is chosen
 * by its own name, not by the bundle id).
 */

export type IdentityStatus = 'local-qa' | 'final';
/** What an approved identifier rests on. Absent means `registered-domain`, the original and preferred basis. */
export type IdentityBasis = 'registered-domain' | 'github-namespace';

export interface Identity {
  status: IdentityStatus;
  appId: string;
  productName: string;
  proposal: {
    appId: string | null;
    basis?: IdentityBasis;
    /** registered-domain only: the domain and who holds it. */
    domain: string | null;
    domainOwner: string | null;
    ownershipDeclaredByOwner: boolean;
    /** github-namespace only: the GitHub account whose `io.github.<account>` namespace the identifier sits in. */
    githubAccount?: string | null;
    accountControlDeclaredByOwner?: boolean;
  };
  preserved: { dataFolders: string[]; keychainServices: string[] };
}

const LOCAL_PREFIX = 'local.';
/** Reverse-DNS: at least two labels, each lower-case letters, digits or hyphens, none starting or ending with a hyphen. */
const REVERSE_DNS = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const PINNED_DATA_FOLDERS = ['Renaski Desktop', 'Renaski Desktop Dev'] as const;
const PINNED_KEYCHAIN_SERVICES = ['Renaski-Desktop', 'Renaski-Desktop-Dev'] as const;
/** A GitHub login: letters, digits and single hyphens, not at either end, at most 39 characters. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Whether an identifier sits under a domain: example.com holds com.example and com.example.anything. */
function underDomain(appId: string, domain: string): boolean {
  const prefix = domain.toLowerCase().split('.').reverse().join('.');
  return appId === prefix || appId.startsWith(`${prefix}.`);
}

export function isReverseDns(value: string): boolean {
  return value.length <= 155 && REVERSE_DNS.test(value);
}

/** What is wrong with the record, for any build; a release adds its own requirements. */
export function identityProblems(identity: Identity, options: { release?: boolean } = {}): string[] {
  const problems: string[] = [];
  if (!isReverseDns(identity.appId)) problems.push(`appId "${identity.appId}" is not a reverse-DNS name`);
  if (JSON.stringify(identity.preserved.dataFolders) !== JSON.stringify(PINNED_DATA_FOLDERS)) problems.push('the data folders changed: an installed app would lose its data');
  if (JSON.stringify(identity.preserved.keychainServices) !== JSON.stringify(PINNED_KEYCHAIN_SERVICES)) problems.push('the Keychain services changed: an installed app would lose its secrets');
  if (identity.status === 'local-qa' && !identity.appId.startsWith(LOCAL_PREFIX)) problems.push('a local-QA identity keeps the `local.` prefix, so no build can pass for a release');
  if (identity.status === 'final') {
    if (identity.appId.startsWith(LOCAL_PREFIX)) problems.push('a final identity is not `local.`');
    const p = identity.proposal;
    const basis = p.basis ?? 'registered-domain';
    if (basis === 'registered-domain') {
      if (!p.ownershipDeclaredByOwner || !p.domain || !p.domainOwner) problems.push('a final identity needs the domain and its holder declared by the owner');
      else if (!underDomain(identity.appId, p.domain)) problems.push(`appId "${identity.appId}" is not under the declared domain ${p.domain}`);
    } else if (basis === 'github-namespace') {
      // The fallback of docs/desktop-release/identity.md section 5: a GitHub account's namespace, which is not a domain
      // anyone registered, so the record may not claim one.
      if (p.domain !== null || p.domainOwner !== null || p.ownershipDeclaredByOwner) problems.push('a GitHub-namespace identity claims no domain and no domain ownership');
      const account = p.githubAccount ?? '';
      if (!GITHUB_LOGIN.test(account) || p.accountControlDeclaredByOwner !== true) problems.push('a GitHub-namespace identity needs the account declared by the owner as one they control');
      else if (!identity.appId.startsWith(`io.github.${account.toLowerCase()}.`)) problems.push(`appId "${identity.appId}" is not under the namespace io.github.${account.toLowerCase()}`);
    } else problems.push(`unknown identity basis "${String(basis)}"`);
    if (identity.appId !== identity.proposal.appId) problems.push('the final appId is not the one the owner approved');
  }
  if (options.release && identity.status !== 'final') problems.push('a release build needs a final identity: it is still local-QA');
  return problems;
}

/** The controlled transition: what changes, what must not, in the order it is done. A reading aid for the release notes, kept as data so a test can hold it. */
export const TRANSITION_STEPS: readonly string[] = [
  'the owner declares the basis: a domain and who holds it, or the GitHub account whose io.github namespace they control (identity.json: proposal)',
  'identity.json moves to status final with appId equal to the approved proposal',
  'the build writes the new CFBundleIdentifier; the data folders and Keychain services are untouched (identityProblems refuses a change)',
  'every nested helper is signed with the new identifier prefix in the same build (the verifier names the identifier of each signature)',
  'a build with the old identifier is installed, data written, then the new build is installed over it and the data and Keychain items are read back',
];
