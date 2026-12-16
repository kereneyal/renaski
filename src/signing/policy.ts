/*
 * What the app may be signed with (ADR 1064, P3-M1a). Pure. The entitlements
 * are the least that each kind of file was shown to need; everything else is
 * refused. A rule applies to the first file path (relative to the .app) it
 * matches, so the list reads from the most specific to the least.
 *
 * `com.apple.security.cs.disable-library-validation` is NOT in any rule. With
 * one Team ID on every file, library validation is satisfied and the entitlement
 * is not needed; it is allowed only as local test scaffolding (`scaffold`), for
 * engineering runs signed ad hoc, where no Team ID exists to satisfy it. A
 * release is never verified with the scaffold.
 */

export const JIT = 'com.apple.security.cs.allow-jit';
export const UNSIGNED_MEMORY = 'com.apple.security.cs.allow-unsigned-executable-memory';
export const NO_LIBRARY_VALIDATION = 'com.apple.security.cs.disable-library-validation';

export interface EntitlementRule {
  /** Matches a path relative to the .app. */
  match: RegExp;
  allowed: readonly string[];
  why: string;
}

/** Filled in from the entitlement test matrix (docs/desktop-release/signing-architecture.md). */
const ENTITLEMENT_RULES: readonly EntitlementRule[] = [
  { match: /^$/, allowed: [JIT], why: 'the app bundle: signing it signs its main program, with the main program\'s entitlements' },
  { match: /^Contents\/MacOS\/Renaski$/, allowed: [JIT], why: 'the main program, and the launcher it runs as Node: V8 compiles code at run time' },
  { match: /^Contents\/Frameworks\/Renaski Helper \((?:Renderer|GPU)\)\.app(?:\/|$)/, allowed: [JIT], why: "the renderer and GPU helpers run V8 and the browser's compositor" },
  { match: /^Contents\/Frameworks\/Renaski Helper\.app(?:\/|$)/, allowed: [JIT], why: 'the utility helper runs the network and storage services, which use V8' },
  { match: /^Contents\/Frameworks\/Renaski Helper \(Plugin\)\.app(?:\/|$)/, allowed: [], why: 'the plugin helper is never started by this app' },
  { match: /.*/, allowed: [], why: 'a library, a program of Postgres or Prisma, a framework: none needs a run-time exception' },
];

/** Never granted, whatever the rule says: devices and personal data the app does not touch, debugging and loosening switches. */
export const FORBIDDEN_ALWAYS: readonly string[] = [
  'com.apple.security.device.camera',
  'com.apple.security.device.audio-input',
  'com.apple.security.device.bluetooth',
  'com.apple.security.device.usb',
  'com.apple.security.device.print',
  'com.apple.security.personal-information.location',
  'com.apple.security.personal-information.addressbook',
  'com.apple.security.personal-information.calendars',
  'com.apple.security.automation.apple-events',
  'com.apple.security.get-task-allow',
  'com.apple.security.cs.disable-executable-page-protection',
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.cs.debugger',
];

export function allowedFor(relPath: string, options: { scaffold?: boolean } = {}): string[] {
  const rule = ENTITLEMENT_RULES.find((r) => r.match.test(relPath));
  return [...(rule?.allowed ?? []), ...(options.scaffold ? [NO_LIBRARY_VALIDATION] : [])];
}

/** What is wrong with the entitlements a file carries: any it may not hold, and any forbidden outright. */
export function entitlementProblems(relPath: string, actual: readonly string[], options: { scaffold?: boolean } = {}): string[] {
  const allowed = new Set(allowedFor(relPath, options));
  const problems: string[] = [];
  for (const key of actual) {
    if (FORBIDDEN_ALWAYS.includes(key)) problems.push(`${relPath}: forbidden entitlement ${key}`);
    else if (key === NO_LIBRARY_VALIDATION && !options.scaffold) problems.push(`${relPath}: ${key} switches library validation off; a release does not carry it`);
    else if (!allowed.has(key)) problems.push(`${relPath}: entitlement ${key} is not in the policy for this file`);
  }
  return problems;
}
