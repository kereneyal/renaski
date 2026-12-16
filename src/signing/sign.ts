import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkApp } from './collect';
import { isDeveloperIdSigned, parseCodesignDetails } from './details';
import { SigningRefusal, describeCommand, signingCommands, type CommandOptions } from './commands';
import { isBundleFolder, signingOrder } from './plan';
import { LIVE_SIGNING_ENABLED } from './live-refusal';

/*
 * Signs a package in the order src/signing/plan.ts gives: every Mach-O file,
 * deepest first, then every bundle, then the app (ADR 1064, P3-M1a and b). The
 * arguments are built by commands.ts; this file only runs them. Ad hoc (`-`) is
 * the engineering run: with `hardened` the hardened runtime is on and each file
 * carries the entitlements src/signing/policy.ts gives it, and `scaffold` adds
 * `disable-library-validation`, which an ad hoc package needs to start at all.
 * With `release` the identity and Team ID come from the signer's environment
 * (release.ts), the timestamp is Apple's, and the scaffold is refused. The
 * `run` seam is how the tests read what would be executed without a certificate.
 */

export interface SignOptions extends CommandOptions {
  /** Executes `codesign`. Default: the real one. */
  run?: (args: string[]) => void;
  /** Called with each command's description before it runs (the identity is masked). */
  log?: (line: string) => void;
}

const ENT = (keys: readonly string[]): string => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys.map((k) => `<key>${k}</key><true/>`).join('')}</dict></plist>`;

export function signApp(app: string, options: SignOptions): { files: number; bundles: number } {
  // A Developer ID signature runs only where live signing is enabled (ADR 1064, B2a): this refuses it before any tool starts.
  if (options.release && !options.run && !LIVE_SIGNING_ENABLED) throw new SigningRefusal('live Developer ID signing is refused in this phase (ADR 1064, B2a): nothing was signed');
  // No ad hoc signature is ever put over a Developer ID one: a package that carries one is not re-signed ad hoc.
  if (!options.release && !options.run) {
    const probe = spawnSync('codesign', ['-dvv', app], { encoding: 'utf8' });
    if (isDeveloperIdSigned(parseCodesignDetails(`${probe.stdout}${probe.stderr}`))) throw new SigningRefusal('this package is signed with a Developer ID: it is not signed ad hoc again');
  }
  const walked = walkApp(app);
  const bundles = walked.bundles.filter((b) => isBundleFolder(path.basename(b)));
  const order = signingOrder(walked.machO.map((m) => m.path), bundles);
  const commands = signingCommands(order, options);
  const run = options.run ?? ((args: string[]): void => void execFileSync('codesign', args, { stdio: ['ignore', 'ignore', 'pipe'] }));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-sign-'));
  try {
    for (const c of commands) {
      const target = c.path === '' ? app : path.join(app, c.path);
      const args = [...c.args];
      if (c.entitlements.length > 0) {
        const file = path.join(work, `${c.path.replace(/[^A-Za-z0-9]+/g, '_') || 'app'}.plist`);
        fs.writeFileSync(file, ENT(c.entitlements));
        args.push('--entitlements', file);
      }
      options.log?.(describeCommand(c, options.release));
      run([...args, target]);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!options.run) execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: ['ignore', 'ignore', 'pipe'] });
  return { files: walked.machO.length, bundles: bundles.length + 1 };
}
