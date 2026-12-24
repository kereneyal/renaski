import { isolatedRunFacts } from './isolated-run';
import { isolatedRunVerdict } from './smoke-guard';

/*
 * Run before `npm start` in CI's isolated job. It reads only the environment
 * and the folders' real paths, never a database, and exits 1 with the reason
 * when the run is not isolated.
 */
const verdict = isolatedRunVerdict(isolatedRunFacts(process.env));
if (!verdict.ok) {
  process.stderr.write(`isolated run refused: ${verdict.reason}\n`);
  process.exit(1);
}
process.stdout.write('isolated run: folders are this run\'s own, secret store is file, no credential or provider variable is set\n');
