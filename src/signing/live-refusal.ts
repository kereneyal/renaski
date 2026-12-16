/*
 * The live-signing refusal (ADR 1064, phase B2a). Any request that would sign
 * with a Developer ID, notarize, staple, upload, publish or distribute is refused
 * before a configuration is read, a keychain is touched, a tool is started or an
 * artifact is written. The answer is exit 3, whatever else is on the command line
 * and whatever the environment holds. This file is pure: the scripts call it.
 */

/** The exit code of a refused live request. */
export const LIVE_REFUSED_EXIT = 3;

/**
 * Live signing is not executable in this phase. `signApp` refuses a release
 * configuration while this is false, so no path can reach `codesign` with a
 * Developer ID through a caller that forgot the flag check.
 */
export const LIVE_SIGNING_ENABLED = false;

/** Names that ask for a live step, lower-case, without dashes. */
const LIVE_NAMES: ReadonlySet<string> = new Set([
  'execute', 'live', 'release', 'sign', 'developer-id', 'developerid', 'notarize', 'notary', 'notarytool',
  'staple', 'stapler', 'submit', 'upload', 'publish', 'distribute', 'authorize-notarization', 'release-sign',
]);

/** Prefixes of names that ask for a live step: `--live-run`, `--notarize-now`, `--sign-with`, `--uploadTo`. */
const LIVE_PREFIXES: readonly string[] = ['execute', 'live', 'sign', 'developer', 'notar', 'staple', 'upload', 'publish', 'distribut', 'release'];

/**
 * The live requests among the arguments, as they were written. Only a token that
 * starts with a dash is a flag; a value (a path, a word) never is. Case, repeated
 * dashes, `=value` and a trailing `=` are not a way out: `--EXECUTE=yes` asks.
 */
export function liveRequests(argv: readonly string[]): string[] {
  const asked: string[] = [];
  for (const token of argv) {
    if (!token.startsWith('-')) continue;
    const name = token.replace(/^-+/, '').split('=')[0]!.trim().toLowerCase().replace(/_/g, '-');
    if (name === '') continue;
    if (LIVE_NAMES.has(name) || LIVE_PREFIXES.some((p) => name.startsWith(p))) asked.push(token);
  }
  return asked;
}

/** The sentence a refused request prints. It names the flags and never a value of the environment. */
export function refusalMessage(asked: readonly string[]): string {
  return `Refused: ${asked.join(', ')} asks for live Developer ID signing, notarization, an upload or a distribution. None of them is executable in this phase (ADR 1064, B2a). Nothing was read, signed or sent.\n`;
}
