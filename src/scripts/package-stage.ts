// `npm run package:stage -- --source <clean checkout> --out <empty folder> [--commit <sha>]`
//
// Copies a desktop payload out of a clean checkout (ADR 1064): the files
// `packaging/allowlist.ts` names and nothing else, after `npm run build` has
// written dist/. It refuses — exit 2, nothing copied — when the checkout is
// not clean (a modified, untracked or ignored file other than node_modules/
// and dist/: a live checkout holds .env, .privacy-terms and the like), when
// HEAD is not --commit, when --out is inside the checkout or not empty, when a
// selected path is a link, or when an allowed path is also forbidden. The
// payload then goes through `npm run package:scan`.

import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { describeAllowlist } from '../packaging/allowlist';
import { assertClean, Refusal, stagePayload } from '../packaging/checkout';

const REFUSED = 2;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const sourceArg = arg('source');
  const outArg = arg('out');
  if (!sourceArg || !outArg) {
    process.stderr.write('Usage: npm run package:stage -- --source <clean checkout> --out <empty folder> [--commit <sha>]\n');
    return REFUSED;
  }
  const source = path.resolve(sourceArg);
  const out = path.resolve(outArg);
  if (out === source || out.startsWith(`${source}${path.sep}`)) throw new Refusal('--out must be outside the checkout');
  if (existsSync(out) && readdirSync(out).length > 0) throw new Refusal('--out must be a new or empty folder');
  const head = assertClean(source, arg('commit'));

  const selection = stagePayload({ checkout: source }, out);

  process.stdout.write(
    [
      `Staged ${selection.included.length} files from ${head} into the payload folder (${selection.excluded.length} left out by the allowlist's exceptions).`,
      'Allowlist:',
      ...describeAllowlist().map((line) => `  ${line}`),
      'Next: npm run package:scan -- --dir <payload folder> --manifest <file>',
      '',
    ].join('\n'),
  );
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`Staging refused: ${err instanceof Refusal ? err.message : err instanceof Error ? err.message : String(err)}\n`);
  process.exit(REFUSED);
}
