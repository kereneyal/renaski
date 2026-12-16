import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describeResult, scanFiles } from '../privacy/guard';
import { loadPrivateTerms } from '../privacy/terms-source';

/*
 * `npm run privacy:scan`: looks for the person's private terms in every tracked text file. Exit 0 when nothing
 * was found, 1 when something was, 2 when the scan could not be performed (no terms): a scan that did not run
 * is never a pass. The terms are never printed.
 */
const SKIP = /\.(png|jpe?g|gif|webm|mp4|woff2?|ttf|pdf|docx|zip|lock)$|package-lock\.json$|^src\/i18n\/catalog\//;

const { terms } = loadPrivateTerms();
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f && !SKIP.test(f))
  .flatMap((file) => {
    try {
      return [{ file, text: readFileSync(file, 'utf8') }];
    } catch {
      return [];
    }
  });
const result = scanFiles(files, terms);
process.stdout.write(`${describeResult(result)}\n`);
process.exit(result.status === 'clean' ? 0 : result.status === 'found' ? 1 : 2);
