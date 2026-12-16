import { closureProblems } from './closure';
import { closureInput, deepVerify, factsFor, walkApp } from './collect';
import { orderProblems, signingOrder } from './plan';
import { signatureProblems } from './verify';

/*
 * The whole signing check of an app as one function (ADR 1064, P3-M1a), shared
 * by `npm run signing:verify` and the self-test that attacks it. Reads the app
 * and runs `codesign`; never contacts Apple.
 */

export interface VerifyAppOptions {
  mode: 'adhoc' | 'release';
  team?: string;
  scaffold?: boolean;
  arch?: 'arm64' | 'x64';
  tolerate?: readonly string[];
}

export interface VerifyAppResult {
  problems: string[];
  native: number;
  bundles: number;
  files: number;
}

export function verifyApp(app: string, options: VerifyAppOptions): VerifyAppResult {
  const collected = walkApp(app);
  const problems: string[] = [];
  // A release is judged on everything: no name is tolerated, and the architecture must be said.
  if (options.mode === 'release') {
    if ((options.tolerate ?? []).length > 0) problems.push('a release is verified with nothing tolerated: --tolerate is refused');
    if (!options.arch) problems.push('a release is verified for an architecture (--arch)');
  }
  for (const f of collected.unreadable) problems.push(`${f}: a native file whose headers cannot be read`);
  const order = signingOrder(collected.machO.map((m) => m.path), collected.bundles);
  problems.push(...orderProblems(order));
  const facts = order.map((u) => factsFor(app, u.path, u.kind));
  problems.push(...signatureProblems(facts, { mode: options.mode, team: options.team, scaffold: options.scaffold }));
  const deep = deepVerify(app);
  if (!deep.ok) problems.push(`(app): the deep signature check fails (${deep.error ?? 'no reason given'})`);
  const input = closureInput(app, collected);
  problems.push(...closureProblems(input.files, { exists: input.exists, tolerated: new Set(options.tolerate ?? []) }));
  if (options.arch) {
    const want = options.arch === 'x64' ? 'x86_64' : 'arm64';
    for (const m of collected.machO) {
      const archs = m.slices.map((s) => s.arch);
      // The bundled Postgres carries both slices until it is thinned; every other native file is exactly the build's own.
      const universalAllowed = /\/@embedded-postgres\//.test(m.path);
      if (!archs.includes(want)) problems.push(`${m.path}: has no ${want} slice (${archs.join(', ')})`);
      else if (!universalAllowed && archs.some((a) => a !== want)) problems.push(`${m.path}: carries ${archs.join(', ')}, a ${want} build holds ${want} only`);
    }
  }
  return { problems, native: collected.machO.length, bundles: collected.bundles.length, files: collected.fileCount };
}
