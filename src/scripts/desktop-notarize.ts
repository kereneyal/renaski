// `npm run desktop:notarize -- --app <Renaski.app> --dmg <Renaski.dmg> [--plan]`
//
// Prints the notarization and stapling plan (ADR 1064, P3-M1b). It has NO
// execute mode in this phase: nothing is uploaded to Apple, nothing is signed.
// The notarytool keychain profile named in RENASKI_NOTARY_PROFILE and the
// signing identity in RENASKI_SIGN_* are the signer's own; without them the plan
// is shown with placeholders.
import path from 'node:path';
import { NOTARY_PROFILE_ENV, notarizationPlan, notaryProfileProblem, renderPlan } from '../signing/notarize';
import { readReleaseConfig } from '../signing/release';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  // A live request is refused before anything is read (ADR 1064, B2a): exit 3, as every live flag.
  const asked = liveRequests(process.argv.slice(2));
  if (asked.length > 0) {
    process.stderr.write(refusalMessage(asked));
    return LIVE_REFUSED_EXIT;
  }
  const app = arg('app');
  const dmg = arg('dmg');
  if (!app || !dmg) {
    process.stderr.write('Usage: npm run desktop:notarize -- --app <Renaski.app> --dmg <Renaski.dmg> [--plan]\nThere is no live mode here: notarization is run by the owner, from this plan.\n');
    return 2;
  }
  const profile = process.env[NOTARY_PROFILE_ENV];
  const problem = notaryProfileProblem(profile);
  const { config, problems } = readReleaseConfig(process.env);
  if (problem) process.stdout.write(`(${problem}; shown with a placeholder)\n`);
  if (!config) process.stdout.write(`(the signing configuration is not set: ${problems.length} thing(s); shown with a placeholder)\n`);
  const plan = notarizationPlan({
    app: path.resolve(app),
    dmg: path.resolve(dmg),
    profile: problem ? '<profile>' : profile!,
    signing: config ?? { identity: 'Developer ID Application: (placeholder) (XXXXXXXXXX)', teamId: 'XXXXXXXXXX', timestampUrl: 'http://timestamp.apple.com/ts01' },
  });
  process.stdout.write(`${renderPlan(plan)}\nNothing was sent to Apple.\n`);
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
