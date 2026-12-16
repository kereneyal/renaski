import { spawnSync } from 'node:child_process';
import { guarded, type CommandRunner } from './tool-policy';

/*
 * The one place in src/release that starts a program (ADR 1064, P3-M1b2a): a
 * runner for local tools, always inside the tool policy. There is no variant of it
 * that is allowed to run Apple's tools, the keychain tool or anything that reaches
 * a network, and only `rcSigningRunner` (DR-RC1) may sign with a Developer ID, with
 * the one identity it is made for; a test holds this file to being the only
 * importer of `child_process` under src/release, and holds the policy to refusing
 * those classes.
 */

const raw: CommandRunner = {
  run(command, args) {
    const r = spawnSync(command, [...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw r.error;
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  },
};

export function localRunner(): CommandRunner {
  return guarded(raw);
}

/**
 * The runner of an RC signing run (DR-RC1, `desktop:release --rc-signing`): the local runner, plus a Developer ID
 * `codesign` with exactly this identity (a SHA-1) and Apple's secure timestamp. Apple's tools, the keychain tool and
 * the network stay refused, as in `localRunner`.
 */
export function rcSigningRunner(identity: string): CommandRunner {
  if (!/^[0-9A-F]{40}$/.test(identity)) throw new Error('an RC signing runner is made for one identity, named by its SHA-1');
  return guarded(raw, { signingIdentity: identity });
}
