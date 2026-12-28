// `npm run ci:usage [-- --repo owner/name] [--from YYYY-MM-DD] [--to YYYY-MM-DD]`:
// the CI usage ledger for a window (ADR 1080), printed as Markdown for
// docs/ci-usage-ledger.md. Read-only: it lists runs and their jobs through the
// GitHub CLI's own sign-in and changes nothing. Defaults: the repository this
// checkout's origin names, the last seven days.
import { execFileSync } from 'node:child_process';
import { ledgerMarkdown, tallyRuns, type UsageRun } from '../ci-usage';
import { remoteSlug } from '../update-status';

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const gh = (path: string): unknown[] =>
  JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', path], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })) as unknown[];

interface ApiRun { id: number; name: string; event: string; head_branch: string | null; conclusion: string | null; created_at: string; run_attempt: number }
interface ApiJob { name: string; labels: string[]; started_at: string | null; completed_at: string | null }

function main(): void {
  const repo = arg('repo') ?? remoteSlug(execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim());
  if (!repo) throw new Error('no GitHub origin here: pass --repo owner/name');
  const to = arg('to') ?? new Date().toISOString().slice(0, 10);
  const from = arg('from') ?? new Date(Date.parse(to) - DEFAULT_DAYS * DAY_MS).toISOString().slice(0, 10);
  const pages = gh(`repos/${repo}/actions/runs?created=${from}..${to}&per_page=100`) as { workflow_runs: ApiRun[] }[];
  const runs: UsageRun[] = [];
  for (const run of pages.flatMap((p) => p.workflow_runs)) {
    const jobs: ApiJob[] = [];
    // Every attempt: a rerun is billed again.
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const jp = gh(`repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`) as { jobs: ApiJob[] }[];
      jobs.push(...jp.flatMap((p) => p.jobs));
    }
    runs.push({
      id: run.id,
      workflow: run.name,
      event: run.event,
      branch: run.head_branch,
      conclusion: run.conclusion,
      createdAt: run.created_at,
      jobs: jobs.map((j) => ({ name: j.name, labels: j.labels, startedAt: j.started_at, completedAt: j.completed_at })),
    });
  }
  process.stdout.write(`${ledgerMarkdown(repo, from, to, tallyRuns(runs))}\n`);
}

main();
