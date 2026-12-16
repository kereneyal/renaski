import { signingCommands, type SigningCommand } from '../signing/commands';
import type { SigningUnit } from '../signing/plan';
import type { ReleaseConfig } from '../signing/release';
import type { ReleaseIo } from './pipeline';
import { rcSigningArgProblems } from './tool-policy';

/*
 * The Release Candidate signing mode (DR-RC1): `desktop:release --rc-signing`. It runs the release pipeline in release
 * mode from a clean checkout through step 9 and stops: the build and its four pre-sign gates with the owner's terms, then
 * Developer ID signing of the application tree, the release verification, the signed application's QA, the disk image
 * made from that signed application, and the image signed and verified. Steps 10 to 13 (notarization, stapling, the
 * final checks, the approval) never run here: the run stops after step 9, the Apple adapters are replaced by refusals,
 * and the runner refuses Apple's tools, the keychain tool and the network whatever is asked.
 *
 * Nothing in the default paths changes: `LIVE_SIGNING_ENABLED` stays false, `localRunner` and `signApp` still refuse a
 * Developer ID, and every live flag (`--sign`, `--release`, `--notarize`, `--upload` …) is still refused with exit 3
 * before any mode starts. This mode is reached only with all four flags below; the identity is chosen by its SHA-1 alone
 * and must resolve, in the keychain's public listing, to exactly one valid Developer ID Application certificate issued by
 * Apple's Developer ID Certification Authority whose full Team ID is the expected one (the F7 identity check, resolveTestCopySigner, done by the command before this mode starts).
 * No private key is read, exported or passed; codesign uses the keychain as macOS allows it.
 */

/** The flags of the mode. None starts with a word the live refusal refuses, and the last three are each required. */
export const RC_SIGNING_FLAGS = {
  mode: '--rc-signing',
  identity: '--rc-identity',
  team: '--rc-expect-team',
  authorized: '--rc-owner-authorized',
} as const;

/** The last step an RC signing run takes: the signed disk image. Notarization is step 10. */
export const RC_STOP_AFTER = 'sign-dmg';

/** Flags that belong to another mode, or would move where the run stops: refused beside --rc-signing. */
const OTHER_MODES = ['--dry-run', '--engineering', '--prepare', '--gates', '--artifact-set', '--stop-after', '--check', '--prepared'];

/** Why these arguments are not an RC signing invocation. Empty means the mode may read its inputs. */
export function rcModeProblems(argv: readonly string[]): string[] {
  const out: string[] = [];
  if (argv.filter((a) => a === RC_SIGNING_FLAGS.mode).length !== 1) out.push(`${RC_SIGNING_FLAGS.mode} is given once`);
  for (const a of argv) {
    const name = a.split('=')[0]!;
    if (OTHER_MODES.includes(name)) out.push(`${name} is not taken by ${RC_SIGNING_FLAGS.mode}: it signs through step 9 and stops`);
  }
  return out;
}

/**
 * The codesign commands of the application tree, inside out, for a release (src/signing/commands.ts): the hardened
 * runtime on every piece, the policy's entitlements and no others, Apple's secure timestamp, never `--deep`. Each is
 * also held to what the RC runner will let through, so a command the runner would refuse is refused here, before the
 * first signature.
 */
export function rcSigningCommands(order: readonly SigningUnit[], config: ReleaseConfig): SigningCommand[] {
  const commands = signingCommands(order, { hardened: true, release: config });
  for (const c of commands) {
    const problems = rcSigningArgProblems('codesign', c.args, config.identity);
    if (problems.length > 0) throw new Error(`${c.path || '(app)'}: ${problems[0]}`);
  }
  return commands;
}

const NEVER = 'an RC signing run never contacts Apple: notarization, stapling and the final checks need the owner\'s separate authorization';

/** The steps an RC signing run must never take, replaced by refusals (on top of stopping after step 9 and the runner's policy). */
export const RC_REFUSED: Pick<ReleaseIo, 'notarize' | 'staple' | 'gatekeeper' | 'finalPrivacy' | 'reverifySigned' | 'reverifyNotarized'> = {
  notarize: () => {
    throw new Error(NEVER);
  },
  staple: () => {
    throw new Error(NEVER);
  },
  gatekeeper: () => {
    throw new Error(NEVER);
  },
  finalPrivacy: () => {
    throw new Error(NEVER);
  },
  reverifySigned: () => ({ problems: ['an RC signing run is never an approval'] }),
  reverifyNotarized: () => ({ problems: ['an RC signing run is never an approval'] }),
};

/**
 * A failure message as a ledger may keep it: the run's output folder named `<out>`, its checkout `<source>`, the home
 * folder `~`, and any other absolute path on this machine `<path>`. Applied to the words before they enter the ledger,
 * so the hash chain is made over what is kept: nothing is edited afterwards.
 */
export function redactRunText(text: string, roots: { out: string; source: string; home: string }): string {
  let t = text;
  for (const [root, name] of [[roots.out, '<out>'], [roots.source, '<source>'], [roots.home, '~']] as const) {
    if (root.length > 1) t = t.split(root).join(name);
    // The same place as macOS also spells it, through /private.
    if (root.startsWith('/var/') || root.startsWith('/tmp/')) t = t.split(`/private${root}`).join(name);
  }
  return t.replace(/\/(?:Users|home|private|var\/folders|Volumes)\/[^\s'"`)\]:,]*/g, '<path>');
}

/** The run's io with every step's failure words redacted (`redactRunText`): what a step throws keeps its meaning, never its place. */
export function redactingIo(io: ReleaseIo, redact: (text: string) => string): ReleaseIo {
  const wrapped: Record<string, unknown> = { ...io };
  for (const [key, value] of Object.entries(io)) {
    if (typeof value !== 'function') continue;
    wrapped[key] = (...args: unknown[]): unknown => {
      try {
        return (value as (...a: unknown[]) => unknown).apply(io, args);
      } catch (err) {
        throw new Error(redact(err instanceof Error ? err.message : String(err)));
      }
    };
  }
  return wrapped as unknown as ReleaseIo;
}
