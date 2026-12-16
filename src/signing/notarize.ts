import { maskIdentity, type ReleaseConfig } from './release';

/*
 * The notarization and stapling workflow as a plan (ADR 1064, P3-M1b). Pure.
 * Nothing here talks to Apple: it renders the commands, in order, that a person
 * with a Developer ID and a notarytool keychain profile runs. The profile is
 * created once by the signer with `xcrun notarytool store-credentials`, which
 * keeps the Apple ID, the app-specific password and the Team ID in their keychain;
 * this repository only ever sees the profile's NAME, taken from the environment.
 * `desktop:notarize` prints the plan and has no execute mode in this phase.
 */

export const NOTARY_PROFILE_ENV = 'RENASKI_NOTARY_PROFILE';

export interface NotaryStep {
  id: string;
  /** What the step proves or does, for the person reading the plan. */
  what: string;
  command: string[];
  /** What must be true before the next step is run. */
  expect: string;
}

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export function notaryProfileProblem(profile: string | undefined): string | null {
  if (!profile) return `${NOTARY_PROFILE_ENV} is not set (the name of a notarytool keychain profile)`;
  if (!PROFILE.test(profile)) return `${NOTARY_PROFILE_ENV} is not a profile name`;
  return null;
}

export function notarizationPlan(input: { app: string; dmg: string; profile: string; signing: ReleaseConfig }): NotaryStep[] {
  const { app, dmg, profile, signing } = input;
  return [
    { id: 'verify-app', what: 'the package is signed for release before anything is sent', command: ['npm', 'run', 'signing:verify', '--', '--app', app, '--mode', 'release', '--team', signing.teamId, '--arch', '<arm64|x64>'], expect: 'Signing check PASSED, with nothing tolerated' },
    { id: 'sign-dmg', what: 'the disk image is signed with the same identity (Apple accepts a signed image)', command: ['codesign', '--force', '--sign', maskIdentity(signing.identity), `--timestamp=${signing.timestampUrl}`, dmg], expect: 'codesign --verify --strict passes on the image' },
    { id: 'submit', what: 'the image is uploaded to Apple\'s notary service and the run waits for the verdict; the log is kept', command: ['xcrun', 'notarytool', 'submit', dmg, '--keychain-profile', profile, '--wait', '--output-format', 'json'], expect: 'status "Accepted"; anything else: read the log with `xcrun notarytool log <id> --keychain-profile …` and stop' },
    { id: 'staple', what: 'the ticket is attached to the image so it opens offline', command: ['xcrun', 'stapler', 'staple', dmg], expect: 'The staple and validate action worked' },
    { id: 'validate', what: 'the stapled ticket is checked', command: ['xcrun', 'stapler', 'validate', dmg], expect: 'The validate action worked' },
    { id: 'assess-dmg', what: 'Gatekeeper judges the image the way a download is judged', command: ['spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', '-vv', dmg], expect: 'accepted, source=Notarized Developer ID' },
    { id: 'assess-app', what: 'Gatekeeper judges the app inside a mounted copy of the image', command: ['spctl', '--assess', '--type', 'execute', '-vv', '<mounted Renaski.app>'], expect: 'accepted, source=Notarized Developer ID' },
    { id: 'integrity', what: 'the stapled image\'s SHA-256 is recorded and compared on the machine that publishes it', command: ['shasum', '-a', '256', dmg], expect: 'the digest is written beside the release record; any later copy must match it' },
  ];
}

/** The commands as a person would paste them; nothing here runs them. */
export function renderPlan(steps: readonly NotaryStep[]): string {
  return steps.map((s, i) => `${i + 1}. ${s.id} — ${s.what}\n   ${s.command.map((c) => (/[\s<>|]/.test(c) ? `'${c}'` : c)).join(' ')}\n   expect: ${s.expect}`).join('\n');
}
