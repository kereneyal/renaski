/*
 * The CI usage ledger's arithmetic (ADR 1080), pure. `npm run ci:usage` reads
 * the runs and their jobs from the Actions API and hands them here.
 *
 * What it measures is the jobs' own clock, each job rounded up to the whole
 * minute. Money is GROSS at the runner rates the billing report charges; what
 * included usage takes off (credits) and what is charged (net) come only from
 * the billing report, and the ledger never adds them to the estimate.
 */

export type RunnerOs = 'linux' | 'windows' | 'macos';

/** USD a runner minute, as the December 2026 billing report charged them (standard runners). */
const USD_PER_MINUTE: Record<RunnerOs, number> = { linux: 0.006, windows: 0.01, macos: 0.062 };

/** The monthly NET target for the account (owner, 2026-12-27). */
const MONTHLY_BUDGET_USD = 16;

export interface UsageJob {
  name: string;
  labels: readonly string[];
  startedAt: string | null;
  completedAt: string | null;
}

export interface UsageRun {
  id: number;
  workflow: string;
  event: string;
  branch: string | null;
  conclusion: string | null;
  createdAt: string;
  jobs: readonly UsageJob[];
}

export function runnerOs(labels: readonly string[]): RunnerOs {
  const l = labels.join(' ').toLowerCase();
  if (l.includes('windows')) return 'windows';
  if (l.includes('macos')) return 'macos';
  return 'linux';
}

/** Whole minutes a job is billed for: zero when it never started, at least one when it ran. */
export function jobMinutes(job: UsageJob): number {
  if (!job.startedAt || !job.completedAt) return 0;
  const ms = Date.parse(job.completedAt) - Date.parse(job.startedAt);
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.ceil(ms / 60_000);
}

export interface Tally {
  runs: number;
  minutes: number;
  usd: number;
}

const empty = (): Tally => ({ runs: 0, minutes: 0, usd: 0 });

export interface UsageReport {
  total: Tally;
  byOs: Record<RunnerOs, Tally>;
  byWorkflow: Map<string, Tally>;
  byEvent: Map<string, Tally>;
  byConclusion: Map<string, Tally>;
  byBranch: Map<string, Tally>;
}

export function tallyRuns(runs: readonly UsageRun[]): UsageReport {
  const report: UsageReport = {
    total: empty(),
    byOs: { linux: empty(), windows: empty(), macos: empty() },
    byWorkflow: new Map(),
    byEvent: new Map(),
    byConclusion: new Map(),
    byBranch: new Map(),
  };
  const add = (map: Map<string, Tally>, key: string, minutes: number, usd: number, first: boolean): void => {
    const t = map.get(key) ?? empty();
    t.minutes += minutes;
    t.usd += usd;
    if (first) t.runs += 1;
    map.set(key, t);
  };
  for (const run of runs) {
    let minutes = 0;
    let usd = 0;
    const osSeen = new Set<RunnerOs>();
    for (const job of run.jobs) {
      const m = jobMinutes(job);
      if (m === 0) continue;
      const os = runnerOs(job.labels);
      const o = report.byOs[os];
      o.minutes += m;
      o.usd += m * USD_PER_MINUTE[os];
      if (!osSeen.has(os)) o.runs += 1;
      osSeen.add(os);
      minutes += m;
      usd += m * USD_PER_MINUTE[os];
    }
    report.total.runs += 1;
    report.total.minutes += minutes;
    report.total.usd += usd;
    add(report.byWorkflow, run.workflow, minutes, usd, true);
    add(report.byEvent, run.event, minutes, usd, true);
    add(report.byConclusion, run.conclusion ?? 'in progress', minutes, usd, true);
    add(report.byBranch, run.branch ?? '(none)', minutes, usd, true);
  }
  return report;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

function table(title: string, map: Map<string, Tally>, limit: number): string[] {
  const rows = [...map.entries()].sort((a, b) => b[1].usd - a[1].usd || b[1].minutes - a[1].minutes).slice(0, limit);
  return [
    `### ${title}`,
    '',
    '| | Runs | Runner min | Gross $ (est.) |',
    '| --- | --- | --- | --- |',
    ...rows.map(([k, t]) => `| ${k.replace(/\|/g, '\\|')} | ${t.runs} | ${t.minutes} | ${usd(t.usd)} |`),
    '',
  ];
}

/** The ledger's Markdown for one window: the measured minutes and the gross estimate; credits and net stay the report's. */
export function ledgerMarkdown(repo: string, from: string, to: string, report: UsageReport): string {
  const { total, byOs } = report;
  return [
    `## ${repo}, ${from} to ${to}`,
    '',
    `Measured: ${total.runs} runs, ${total.minutes} runner minutes (Linux ${byOs.linux.minutes}, Windows ${byOs.windows.minutes}, macOS ${byOs.macos.minutes}).`,
    `Gross at the runner rates (estimate): ${usd(total.usd)}. Credits and net come from the billing report; the target is ${usd(MONTHLY_BUDGET_USD)} a month net.`,
    '',
    ...table('By workflow', report.byWorkflow, 15),
    ...table('By event', report.byEvent, 10),
    ...table('By conclusion', report.byConclusion, 10),
    ...table('By branch', report.byBranch, 15),
  ].join('\n');
}
