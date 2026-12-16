import { FORBIDDEN_ALWAYS, NO_LIBRARY_VALIDATION, allowedFor } from './policy';
import type { SigningUnit } from './plan';
import { maskIdentity, type ReleaseConfig } from './release';

/*
 * The `codesign` commands of a signing run, as data (ADR 1064, P3-M1b). Pure:
 * the order is the plan's, the entitlements are the policy's, and the release
 * form is refused anything that would weaken it. Both the engineering run
 * (ad hoc) and the release run are built here, so a test reads the very
 * arguments that would be executed.
 */

export interface SigningCommand {
  /** Relative to the .app; '' is the app. */
  path: string;
  /** The arguments after `codesign`, without the target. */
  args: string[];
  /** The entitlements the file is signed with. */
  entitlements: string[];
}

export interface CommandOptions {
  hardened: boolean;
  /** Engineering only: library validation off, so ad hoc files can load each other. */
  scaffold?: boolean;
  /** A Developer ID signature: the identity and a secure timestamp. Implies the hardened runtime and forbids the scaffold. */
  release?: ReleaseConfig;
  /** Replaces the policy's entitlements for a path (the test matrix and the self-test). Never for a release. */
  entitlementsFor?: (rel: string) => readonly string[] | undefined;
}

export class SigningRefusal extends Error {}

export function signingCommands(order: readonly SigningUnit[], options: CommandOptions): SigningCommand[] {
  if (options.release) {
    if (options.scaffold) throw new SigningRefusal('a release is not signed with the library-validation scaffold');
    if (options.entitlementsFor) throw new SigningRefusal('a release takes the policy\'s entitlements and no others');
    if (!options.hardened) throw new SigningRefusal('a release is signed with the hardened runtime');
  }
  return order.map((unit) => {
    const keys = [...new Set(options.entitlementsFor?.(unit.path) ?? allowedFor(unit.path, { scaffold: options.scaffold }))];
    const extra = options.entitlementsFor && options.scaffold && !keys.includes(NO_LIBRARY_VALIDATION) ? [NO_LIBRARY_VALIDATION] : [];
    const entitlements = [...keys, ...extra];
    if (options.release) {
      const bad = entitlements.filter((k) => k === NO_LIBRARY_VALIDATION || FORBIDDEN_ALWAYS.includes(k));
      if (bad.length > 0) throw new SigningRefusal(`${unit.path || '(app)'}: ${bad.join(', ')} cannot be in a release`);
    }
    const args = ['--force', '--sign', options.release ? options.release.identity : '-'];
    if (options.release) {
      args.push(`--timestamp=${options.release.timestampUrl}`);
      if (options.release.keychain) args.push('--keychain', options.release.keychain);
    } else args.push('--timestamp=none');
    if (options.hardened) args.push('--options', 'runtime');
    return { path: unit.path, args, entitlements: options.hardened ? entitlements : [] };
  });
}

/** The command as a log may show it: the identity masked, the entitlements named. */
export function describeCommand(c: SigningCommand, release?: ReleaseConfig): string {
  const args = release ? c.args.map((a) => (a === release.identity ? maskIdentity(a) : a)) : c.args;
  return `codesign ${args.join(' ')}${c.entitlements.length ? ` --entitlements <${c.entitlements.map((e) => e.replace('com.apple.security.', '')).join(', ')}>` : ''} ${c.path || '(app)'}`;
}
