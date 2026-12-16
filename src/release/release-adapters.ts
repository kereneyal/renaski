import { parseCodesignDetails, isDeveloperIdSigned } from '../signing/details';
import { parseNotaryResult, parseSpctl, parseStapleResult, parseStaplerValidate, type ToolVerdict } from './apple-output';
import type { Artifact } from './model';
import type { ReleaseIo } from './pipeline';
import type { CommandResult, CommandRunner } from './tool-policy';

/*
 * The adapters for release steps 5 to 12 (ADR 1064, P3-M1b2a): the commands a
 * Developer ID release runs, built and read in one place, behind two seams, so the
 * whole of it is tested without a certificate or Apple. `runner` is the only way
 * anything is started (always inside the tool policy: in B2a it cannot start an
 * Apple tool or a Developer ID signature; only a replay of stored outputs can
 * answer for them, and those replays are labelled). `ops` is the disk: digests,
 * copies, signing and verifying a tree. Nothing here logs an identity, a profile
 * name or a path; a failure says what step failed and what it found, in words.
 */

export interface AdapterConfig {
  /** The certificate's name or SHA-1, from the signer's environment. Never printed. */
  identity: string;
  teamId: string;
  timestampUrl: string;
  keychain?: string;
  /** The notarytool keychain profile's NAME, from the environment. Never printed. */
  notaryProfile: string;
  arch: 'arm64' | 'x64';
}

export type StepPaths = Record<'signedApp' | 'dmg' | 'signedDmg' | 'notarizedDmg', string>;

export interface TreeOps {
  digest(artifact: Artifact): string | undefined;
  copy(from: Artifact, to: Artifact): void;
  /** Signs the application tree in order, running each `codesign` through `run`. */
  signTree(app: string, run: (args: string[]) => void): void;
  /** The release verification of the application tree (Developer ID, one team, timestamps, hardened runtime, library validation on, nothing tolerated). */
  verifyTree(app: string, team: string, arch: 'arm64' | 'x64'): string[];
  /** Runs `fn` with the disk image mounted read-only, giving it the application inside. */
  withMountedApp<T>(dmg: string, fn: (app: string) => T): T;
}

class AdapterError extends Error {}

type Adapted = Pick<ReleaseIo, 'signApp' | 'verifySigned' | 'signDmg' | 'notarize' | 'staple' | 'gatekeeper' | 'reverifySigned' | 'reverifyNotarized'>;

export function releaseAdapters(deps: { runner: CommandRunner; config: AdapterConfig; paths: StepPaths; ops: TreeOps }): Adapted {
  const { runner, config, paths, ops } = deps;
  const run = (command: string, args: string[]): CommandResult => runner.run(command, args);
  /** For a command that has to succeed: the failure names the command, never its arguments. */
  const must = (command: string, args: string[], what: string): CommandResult => {
    const r = run(command, args);
    if (r.status !== 0) throw new AdapterError(`${what} failed (exit ${r.status})`);
    return r;
  };
  const stapleOutput = (r: CommandResult): string => `${r.stdout}\n${r.stderr}`;
  const signArgs = (): string[] => ['--force', '--sign', config.identity, `--timestamp=${config.timestampUrl}`, '--options', 'runtime', ...(config.keychain ? ['--keychain', config.keychain] : [])];

  const gatekeeperVerdict = (image: string): ToolVerdict => {
    const dmg = run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '-vv', image]);
    const dmgVerdict = parseSpctl(`${dmg.stdout}\n${dmg.stderr}`, dmg.status);
    if (!dmgVerdict.ok) return { ok: false, why: `the image: ${dmgVerdict.why}` };
    return ops.withMountedApp(image, (app) => {
      const a = run('spctl', ['--assess', '--type', 'execute', '-vv', app]);
      const v = parseSpctl(`${a.stdout}\n${a.stderr}`, a.status);
      return v.ok ? { ok: true } : { ok: false, why: `the application in the image: ${v.why}` };
    });
  };
  const notarizedProblems = (): string[] => {
    const problems: string[] = [];
    const v = run('xcrun', ['stapler', 'validate', paths.notarizedDmg]);
    const sv = parseStaplerValidate(stapleOutput(v), v.status);
    if (!sv.ok) problems.push(`the ticket does not validate: ${sv.why}`);
    const g = gatekeeperVerdict(paths.notarizedDmg);
    if (!g.ok) problems.push(`Gatekeeper: ${g.why}`);
    return problems;
  };

  return {
    signApp(kind) {
      if (kind !== 'developer-id') throw new AdapterError(`the release signing adapter signs with a Developer ID, not ${kind}`);
      // Each command goes through the policy-guarded runner; the identity is in the arguments and in nothing that is logged.
      ops.signTree(paths.signedApp, (args) => void must('codesign', args, 'a codesign step'));
    },
    verifySigned: () => ({ problems: ops.verifyTree(paths.signedApp, config.teamId, config.arch) }),
    signDmg(kind) {
      if (kind !== 'developer-id') throw new AdapterError(`the disk image is signed with a Developer ID, not ${kind}`);
      ops.copy('dmg', 'signed-dmg');
      must('codesign', [...signArgs(), paths.signedDmg], 'signing the disk image');
      const problems: string[] = [];
      const verify = run('codesign', ['--verify', '--strict', paths.signedDmg]);
      if (verify.status !== 0) problems.push('the image signature does not verify');
      const shown = run('codesign', ['-dvv', paths.signedDmg]);
      const info = parseCodesignDetails(`${shown.stdout}\n${shown.stderr}`);
      if (!isDeveloperIdSigned(info)) problems.push('the image is not signed with a Developer ID Application certificate');
      else {
        if (info.teamId !== config.teamId) problems.push('the image carries a different Team ID than the application');
        if (!info.timestamp) problems.push('the image signature has no secure timestamp');
      }
      return { problems };
    },
    notarize(dmgSha256) {
      // The image on disk is the one authorized: checked again at the moment of submission.
      if (ops.digest('signed-dmg') !== dmgSha256) throw new AdapterError('the disk image is not the one that was authorized');
      const r = run('xcrun', ['notarytool', 'submit', paths.signedDmg, '--keychain-profile', config.notaryProfile, '--wait', '--output-format', 'json']);
      const outcome = parseNotaryResult(r.stdout, r.status);
      if (outcome.kind === 'accepted') return { accepted: true, submittedSha256: dmgSha256, detail: 'Apple reports Accepted' };
      if (outcome.kind === 'rejected') return { accepted: false, submittedSha256: dmgSha256, detail: `Apple reports ${outcome.status}` };
      if (outcome.kind === 'in-progress') return { accepted: false, submittedSha256: dmgSha256, detail: 'the submission is still in progress: not accepted' };
      return { accepted: false, submittedSha256: dmgSha256, detail: `invalid response: ${outcome.why}` };
    },
    staple() {
      ops.copy('signed-dmg', 'notarized-dmg');
      const st = run('xcrun', ['stapler', 'staple', paths.notarizedDmg]);
      const stapled = parseStapleResult(stapleOutput(st), st.status);
      if (!stapled.ok) return { valid: false, detail: `staple: ${stapled.why}` };
      const v = run('xcrun', ['stapler', 'validate', paths.notarizedDmg]);
      const valid = parseStaplerValidate(stapleOutput(v), v.status);
      return valid.ok ? { valid: true, detail: 'stapled and validated' } : { valid: false, detail: `validate: ${valid.why}` };
    },
    gatekeeper() {
      const g = gatekeeperVerdict(paths.notarizedDmg);
      return g.ok ? { accepted: true, detail: 'accepted as a notarized Developer ID' } : { accepted: false, detail: g.why ?? 'rejected' };
    },
    reverifySigned: () => ({ problems: ops.verifyTree(paths.signedApp, config.teamId, config.arch) }),
    reverifyNotarized: () => ({ problems: notarizedProblems() }),
  };
}

/** The environment a pipeline run uses: the local parts (build, QA, image, scans), the adapters of steps 5 to 12, and the label of where the evidence comes from. */
export type LocalParts = Pick<ReleaseIo, 'now' | 'digest' | 'verifySource' | 'build' | 'validatePayload' | 'privacyLocal' | 'qaSigned' | 'makeDmg' | 'finalPrivacy' | 'readiness' | 'authorizations'>;

export function composeReleaseIo(local: LocalParts, adapted: Adapted, evidenceSource: ReleaseIo['evidenceSource']): ReleaseIo {
  return { ...local, ...adapted, evidenceSource };
}
