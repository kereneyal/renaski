/*
 * What a release run may execute (ADR 1064, P3-M1b2a). Pure. Every command the
 * release adapters run goes through one runner, and that runner is wrapped by this
 * policy. In B2a the policy permits local, read-or-build tools and nothing else:
 * Apple's notary and stapling tools, Gatekeeper's assessor, a signing command with
 * any identity but ad hoc, the keychain tool, and every program that moves data
 * off the machine are refused before they start, whatever the caller passes and
 * whatever an authorization says. There is no live runner for them anywhere in the
 * code: the only way an Apple tool "runs" in B2a is a replay of a stored output,
 * and what such a replay produces is labelled recorded and can never satisfy a
 * release gate. *
 * DR-RC1 adds one narrow exception, and only where a runner is built for it
 * (`rcSigningRunner` in local-runner.ts, reached only by `desktop:release
 * --rc-signing` with the owner's explicit inputs): a `codesign` that signs with
 * exactly the one identity named by its SHA-1, with Apple's secure timestamp, and
 * with no keychain and no `--deep`. Every other class stays refused there too:
 * Apple's tools (notarytool, stapler, spctl), the keychain tool and the network.
 */

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(command: string, args: readonly string[]): CommandResult;
}

export type CommandClass = 'local' | 'apple' | 'live-signing' | 'keychain' | 'network' | 'unknown';

const NETWORK = new Set(['curl', 'wget', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'ssh', 'gh', 'aws', 'gsutil', 'rclone', 'osascript', 'open', 'nscurl', 'transporter', 'iTMSTransporter']);
const APPLE = new Set(['xcrun', 'notarytool', 'stapler', 'altool', 'spctl', 'productsign', 'productbuild', 'syspolicy_check']);
const KEYCHAIN = new Set(['security']);
/** Programs that run whatever they are given (a shell, an interpreter, a wrapper): what they would run cannot be classified, so they are never local. */
const LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'env', 'sudo', 'su', 'xargs', 'python', 'python3', 'perl', 'ruby', 'osascript', 'launchctl', 'arch', 'nohup', 'time', 'npx', 'npm', 'tsx']);
const LOCAL = new Set(['hdiutil', 'ditto', 'codesign', 'node', 'clang', 'shasum', 'lipo', 'otool', 'file', 'git', 'ls', 'cp', 'mkdir', 'rm']);
/** The git subcommands that only read the local repository. Anything else (push, fetch, clone, ls-remote, submodule, a config that names a remote helper) is not local. */
const GIT_LOCAL = new Set(['rev-parse', 'status', 'diff', 'ls-files', 'show', 'log', 'cat-file', 'archive', 'worktree']);
/** hdiutil verbs that work on a local image; an URL is refused separately. */
const HDIUTIL_LOCAL = new Set(['attach', 'detach', 'create', 'verify', 'imageinfo', 'convert']);
/** An argument that names a remote place: any scheme a tool could fetch from or send to. */
const REMOTE_ARG = /^[a-z][a-z0-9+.-]*:\/\//i;

const base = (command: string): string => command.slice(command.lastIndexOf('/') + 1);

/** The identity a codesign invocation signs with, in any of the spellings codesign accepts (`--sign X`, `--sign=X`, `-s X`, `-fs X`), or undefined when it does not sign. */
export function codesignIdentity(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    if (a === '--') break;
    if (a.startsWith('--sign=')) return a.slice('--sign='.length);
    if (a === '--sign') return args[i + 1] ?? '';
    // A cluster of short options: `-s` takes the next argument, wherever it is in the cluster.
    if (/^-[A-Za-z]+$/.test(a) && a.includes('s')) return args[i + 1] ?? '';
  }
  return undefined;
}

/** Which kind of command this is. A codesign that signs with anything but `-`, or reaches a keychain, is live signing; one that only verifies or displays is local. */
export function classify(command: string, args: readonly string[]): CommandClass {
  const name = base(command);
  if (NETWORK.has(name)) return 'network';
  if (KEYCHAIN.has(name)) return 'keychain';
  if (APPLE.has(name)) return 'apple';
  if (LAUNCHERS.has(name)) return 'unknown';
  if (!LOCAL.has(name)) return 'unknown';
  if (name === 'codesign') {
    // A Developer ID signature is live signing whatever else it carries (its timestamp URL included).
    const identity = codesignIdentity(args);
    if (identity !== undefined && identity !== '-') return 'live-signing';
    if (args.some((a) => a === '--keychain' || a.startsWith('--keychain='))) return 'keychain';
  }
  if (args.some((a) => REMOTE_ARG.test(a) || /=[a-z][a-z0-9+.-]*:\/\//i.test(a))) return 'network';
  if (name === 'git') {
    const sub = args.find((a) => !a.startsWith('-'));
    if (args.some((a) => a === '-c' || a.startsWith('--exec-path') || a.startsWith('--upload-pack'))) return 'unknown';
    return sub !== undefined && GIT_LOCAL.has(sub) ? 'local' : 'network';
  }
  if (name === 'hdiutil') return HDIUTIL_LOCAL.has(args[0] ?? '') ? 'local' : 'unknown';
  if (name === 'node') {
    // node runs a file of ours, or reports itself; code passed on the command line is not classifiable.
    if (args.some((a) => /^(-e|-p|--eval|--print|-r|--require|--import|--loader|--experimental-loader)(=|$)/.test(a))) return 'unknown';
    return 'local';
  }
  return 'local';
}

export class ForbiddenCommand extends Error {
  readonly commandClass: CommandClass;
  constructor(commandClass: CommandClass) {
    // The message never carries the arguments: they can hold an identity, a profile name or a path.
    super(`refused by the release tool policy: a ${commandClass} command is not permitted in this phase`);
    this.commandClass = commandClass;
  }
}

/** Apple's secure timestamp service: the only timestamp a Developer ID signature is made with. */
export const APPLE_TIMESTAMP_ARG = '--timestamp=http://timestamp.apple.com/ts01';
const SHA1 = /^[0-9A-F]{40}$/;

/**
 * Why a Developer ID `codesign` is not the one an RC signing run may start (DR-RC1). Empty means it signs with exactly
 * `identity` (a SHA-1, upper case), once, with Apple's secure timestamp, and names no keychain and no `--deep`. The
 * reasons never carry an argument.
 */
export function rcSigningArgProblems(command: string, args: readonly string[], identity: string): string[] {
  const out: string[] = [];
  if (base(command) !== 'codesign') out.push('only codesign signs');
  if (!SHA1.test(identity)) out.push('the authorized identity is not a SHA-1');
  if (args.some((a) => /^--deep(=|$)/.test(a))) out.push('signing with --deep');
  const signs = args.filter((a) => a === '--sign').length;
  if (signs !== 1 || args[args.indexOf('--sign') + 1] !== identity) out.push('a signature by another identity than the one authorized');
  if (args.some((a) => /^--sign=|^-s$|^-[A-Za-z]*s[A-Za-z]*$/.test(a) || /keychain/i.test(a))) out.push('an identity or keychain argument outside --sign');
  const stamps = args.filter((a) => a.startsWith('--timestamp'));
  if (stamps.length !== 1 || stamps[0] !== APPLE_TIMESTAMP_ARG) out.push("a signature without Apple's secure timestamp");
  // The only other address a signing command may carry is the timestamp's: anything else would send something elsewhere.
  if (args.some((a) => a !== APPLE_TIMESTAMP_ARG && (REMOTE_ARG.test(a) || /=[a-z][a-z0-9+.-]*:\/\//i.test(a)))) out.push('a remote address');
  return out;
}

/**
 * Wraps a runner so only what the policy permits ever reaches it. `recorded` is the one exception: a replay (which runs
 * nothing) may answer for Apple's tools. `signingIdentity` (DR-RC1) lets through a Developer ID `codesign` that
 * `rcSigningArgProblems` accepts for that identity, and nothing else that is not local.
 */
export function guarded(inner: CommandRunner, options: { replayOnly?: ReadonlySet<CommandClass>; signingIdentity?: string } = {}): CommandRunner {
  return {
    run(command, args) {
      const cls = classify(command, args);
      const rcSigning = cls === 'live-signing' && options.signingIdentity !== undefined && rcSigningArgProblems(command, args, options.signingIdentity).length === 0;
      if (cls !== 'local' && !rcSigning && !options.replayOnly?.has(cls)) throw new ForbiddenCommand(cls);
      return inner.run(command, args);
    },
  };
}

/** A stored answer for one command: matched on the tool and its first arguments, never on a path. */
export interface RecordedReply {
  match: (command: string, args: readonly string[]) => boolean;
  result: CommandResult;
}

/**
 * Answers Apple's tools from stored outputs and runs nothing. A command with no recorded answer fails with status 127,
 * and the replay is labelled: this runner is only ever paired with evidence marked `recorded`.
 */
export function recordedRunner(replies: readonly RecordedReply[], onCall?: (command: string, args: readonly string[]) => void): CommandRunner & { readonly label: 'recorded' } {
  return {
    label: 'recorded',
    run(command, args) {
      onCall?.(command, args);
      const reply = replies.find((r) => r.match(command, args));
      return reply ? reply.result : { status: 127, stdout: '', stderr: 'no recorded answer for this command' };
    },
  };
}
