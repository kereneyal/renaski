// `npm run desktop:sign -- --app <Renaski.app> --arch arm64|x64 [--plan]`
//
// The Developer ID signing of a built package (ADR 1064, P3-M1b). It only PRINTS
// the plan: the leaf-first `codesign` commands, with the entitlements each file
// would carry and the identity masked; nothing is signed. A live request
// (`--execute` and every other name in live-refusal.ts) is refused with exit 3
// before anything is read, in phase B2a: the signing runner is not reachable from
// this command, whatever the environment holds.
import path from 'node:path';
import { walkApp } from '../signing/collect';
import { describeCommand, signingCommands } from '../signing/commands';
import { isBundleFolder, signingOrder } from '../signing/plan';
import { readReleaseConfig } from '../signing/release';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  // Refused before anything is read: no configuration, no keychain, no tool, no artifact (ADR 1064, B2a).
  const asked = liveRequests(process.argv.slice(2));
  if (asked.length > 0) {
    process.stderr.write(refusalMessage(asked));
    return LIVE_REFUSED_EXIT;
  }
  const appArg = arg('app');
  const arch = arg('arch');
  if (!appArg || (arch !== 'arm64' && arch !== 'x64')) {
    process.stderr.write('Usage: npm run desktop:sign -- --app <Renaski.app> --arch arm64|x64 [--plan]\n');
    return 2;
  }
  if (process.platform !== 'darwin') {
    process.stderr.write('Signing runs on macOS (it uses codesign).\n');
    return 2;
  }
  const app = path.resolve(appArg);
  const { config, problems } = readReleaseConfig(process.env);
  if (!config) process.stdout.write(`(no usable signing configuration in the environment: ${problems.length} thing(s) to set before a live signing, which this phase does not run; the plan below uses a placeholder)\n`);
  const walked = walkApp(app);
  const order = signingOrder(walked.machO.map((m) => m.path), walked.bundles.filter((b) => isBundleFolder(path.basename(b))));
  const placeholder = { identity: 'Developer ID Application: (placeholder) (XXXXXXXXXX)', teamId: 'XXXXXXXXXX', timestampUrl: 'http://timestamp.apple.com/ts01' };
  const release = config ?? placeholder;
  for (const c of signingCommands(order, { hardened: true, release })) process.stdout.write(`${describeCommand(c, release)}\n`);
  process.stdout.write(`${order.length} signing step(s), leaf first. Nothing was signed.\n`);
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`Nothing was signed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
