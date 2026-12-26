// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';

/*
 * The no-AI first run, as a new user meets it (release acceptance; Windows 11
 * acceptance of 2026-12-25, ADR 1078, ADR 1079). On a new, empty database:
 * setup's screens, the sources it offers, Find jobs on two fixture boards,
 * what was stored and turned away, the jobs on Jobs and the board marked Not
 * scored, a status change, then a second process (the restart) that finds
 * them and Today pointing at them. No API key, no AI engine, no paid service:
 * every request leaves through a stub that answers the two fixture boards and
 * refuses the rest, and the AI ledger must stay empty.
 *
 *   npm run drill:first-run   (builds, then runs it in a cluster the ADR 1077 harness makes)
 *
 * It refuses a database that is not a new install's. Hand-run, and in CI on a
 * database of its own (.github/workflows/test.yml); never on a live install.
 */

import './first-run-drill-env';
import { spawnSync } from 'node:child_process';
import { init } from '../init';
import { app } from '../web/app';
import { prisma } from '../db';
import { getFetchRun } from '../web/fetch-runs';

const AFTER_RESTART = '--after-restart';
const FIXTURE_HOSTS = ['remotive.com', 'boards-api.greenhouse.io'];
/** The board the catalog measured hiring product leadership in Israel (starter-packs/markets.json). */
const ISRAELI_BOARD = '|GREENHOUSE|payoneer';
const RUN_WAIT_MS = 30_000;
const RUN_POLL_MS = 100;

type Check = { name: string; ok: boolean; detail?: unknown };
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail?: unknown): void => {
  checks.push({ name, ok, ...(ok || detail === undefined ? {} : { detail }) });
};

/** Every request the process makes: the fixture boards answer, everything else is refused and kept. */
const asked: string[] = [];
function stubNetwork(): void {
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    if (url.startsWith('https://remotive.com/')) {
      return json({ jobs: [{ id: 1, url: 'https://remotive.com/1', title: 'Backend Engineer', company_name: 'Remote Co', candidate_required_location: 'Worldwide', description: '<p>Node.js services.</p>' }] });
    }
    if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/payoneer/')) {
      const job = (id: number, title: string, location: string) => ({
        id,
        title,
        content: '&lt;p&gt;Lead the product.&lt;/p&gt;',
        absolute_url: `https://job-boards.greenhouse.io/payoneer/jobs/${id}`,
        updated_at: new Date().toISOString(),
        location: { name: location },
        offices: [],
      });
      return json({
        jobs: [
          job(101, 'Director of Product', 'Tel Aviv, Israel'),
          job(102, 'Director of Product Design', 'Tel Aviv, Israel'),
          job(103, 'VP Product', 'Bengaluru, India'),
          job(104, 'Head of Product', 'Remote - USA'),
          job(105, 'Director, Product Marketing', 'Tel Aviv, Israel'),
          job(106, 'Head of Product', 'New York, NY (On-site)'),
        ],
        meta: { total: 6 },
      });
    }
    throw new TypeError(`first-run drill: no network (${new URL(url).host})`);
  }) as typeof fetch;
}

/** A request that was neither a fixture nor this machine: an outside service was asked. */
function outsideRequests(): string[] {
  return asked.filter((u) => {
    const host = new URL(u).hostname;
    return !FIXTURE_HOSTS.includes(host) && host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]';
  });
}

async function main(): Promise<number> {
  stubNetwork();
  const ORIGIN = { origin: 'http://localhost', host: 'localhost' };
  const get = (u: string): Promise<Response> => Promise.resolve(app.request(u, { headers: ORIGIN }));
  const post = (u: string, form: [string, string][]): Promise<Response> =>
    Promise.resolve(app.request(u, { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }));
  const text = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  try {
    if (!process.argv.includes(AFTER_RESTART)) {
      await init();
      const settings = await prisma.appSettings.findFirst();
      const stored = await prisma.job.count();
      if (settings?.setupCompletedAt || stored > 0) {
        process.stderr.write('first-run drill refused: this database is not a new install (setup done, or jobs stored)\n');
        return 2;
      }
      check('a new install has automatic search off', settings?.fetchingEnabled === false);
      check('a new install has automatic AI scoring off (ADR 1079)', settings?.autoScoring === false);
      const settingsHtml = await (await get('/settings?tab=profile')).text();
      check('Settings shows automatic AI scoring, switched off', /action="\/settings\/auto-scoring-toggle"/.test(settingsHtml));

      // Screen 1: three product-leadership titles. It asks no seniority (ONB-003).
      const profileHtml = await (await get('/welcome?step=profile')).text();
      check('setup asks no seniority', !/name="seniority"/.test(profileHtml));
      const titles = ['director-of-product', 'head-of-product', 'vp-product'];
      const r1 = await post('/welcome/profile', [['titleMatching', 'strict'], ...titles.map((id): [string, string] => ['titleIds', id])]);
      check('profile saved', r1.status === 303, r1.headers.get('location'));
      // Screen 2: lives in Israel, looks in Israel and at remote roles open worldwide, every arrangement.
      const r2 = await post('/welcome/place', [['residence', 'IL'], ['countries', 'IL'], ['worldwideRemote', '1'], ['workplace', 'REMOTE'], ['workplace', 'HYBRID'], ['workplace', 'ONSITE']]);
      check('place saved', r2.status === 303, r2.headers.get('location'));
      const profile = await prisma.profile.findFirst({ orderBy: { id: 'asc' } });
      check('no seniority stored', (profile?.seniority.length ?? -1) === 0, profile?.seniority);

      // Screen 3: what is offered and ticked; opening it switches nothing on.
      const activeBefore = await prisma.company.count({ where: { active: true } });
      const sourcesHtml = await (await get('/welcome?step=sources')).text();
      const boxes = [...sourcesHtml.matchAll(/<input type="checkbox" name="sourceKey" value="([^"]+)"([^>]*)>/g)].map((m) => ({ key: (m[1] ?? '').replace(/&amp;/g, '&'), checked: /checked/.test(m[2] ?? '') }));
      check('opening the sources step switches nothing on', (await prisma.company.count({ where: { active: true } })) === activeBefore);
      const board = boxes.find((b) => b.key.includes(ISRAELI_BOARD));
      check('a board hiring the picked titles in Israel is offered, ticked', board?.checked === true, boxes);
      check('engineering-only feeds are offered unticked', ['catalog:REMOTIVE:remotive', 'catalog:WEWORKREMOTELY:back-end-programming'].every((k) => boxes.find((b) => b.key === k)?.checked === false), boxes);
      if (!board) return report();

      // Find jobs on that board, and Remotive ticked by hand, to see an engineering posting turned away.
      const r3 = await post('/welcome/search', [board.key, 'catalog:REMOTIVE:remotive'].map((k): [string, string] => ['sourceKey', k]));
      const runId = new URL(r3.headers.get('location') ?? '/', 'http://x').searchParams.get('run') ?? '';
      for (let waited = 0; waited < RUN_WAIT_MS && getFetchRun(runId)?.stage !== 'done'; waited += RUN_POLL_MS) await new Promise((r) => setTimeout(r, RUN_POLL_MS));
      check('Find jobs ran to its end', getFetchRun(runId)?.stage === 'done');
      const searchHtml = await (await get(`/welcome?step=search&run=${runId}`)).text();
      const stages = [...searchHtml.matchAll(/data-stage="(\w+)"><div class="[^"]*">[^<]*<\/div><div class="[^"]*">([^<]*)</g)].map((m) => [m[1], m[2]]);
      check('five stages, AI scoring "Did not run"', stages.length === 5 && stages[3]?.[1] === 'Did not run' && stages[4]?.[1] === 'Did not run', stages);
      check('no schedule is preselected', !/name="cadence"[^>]*checked/.test(searchHtml));

      const jobs = await prisma.job.findMany({ select: { id: true, title: true, location: true, fitScore: true } });
      check('Director of Product (Tel Aviv) stored', jobs.some((j) => j.title === 'Director of Product'), jobs);
      check('Product Design and Product Marketing turned away', !jobs.some((j) => /Design|Marketing/.test(j.title)), jobs);
      check('"Remote - USA" and on-site New York turned away', !jobs.some((j) => /USA|New York/.test(j.location)), jobs);
      check('Bengaluru with no stated arrangement kept', jobs.some((j) => j.location.includes('Bengaluru')), jobs);
      check('Backend Engineer turned away', !jobs.some((j) => j.title === 'Backend Engineer'), jobs);
      check('nothing scored', jobs.every((j) => j.fitScore === null), jobs);

      const jobsHtml = await (await get('/jobs?view=unreviewed')).text();
      check('Jobs (Unreviewed) lists every stored job', jobs.length > 0 && jobs.every((j) => jobsHtml.includes(`/jobs/${j.id}`)));
      check('Jobs marks them Not scored', /data-not-scored="1"/.test(jobsHtml));
      check('Jobs tags Location unverified', /data-place-unverified="1"/.test(jobsHtml));
      const boardHtml = await (await get('/board')).text();
      check("the board's New column holds them", jobs.every((j) => boardHtml.includes(`/jobs/${j.id}"`)));
      check('the board marks them Not scored', /data-not-scored="1"/.test(boardHtml));

      const refused = await post('/welcome/finish', []);
      check('finishing without a schedule is refused', /step=search/.test(refused.headers.get('location') ?? ''));
      await post('/welcome/finish', [['cadence', 'manual']]);
      const after = await prisma.appSettings.findFirst();
      check('"Only when I ask" keeps automatic search off', after?.fetchingEnabled === false && after.setupCompletedAt !== null);
      check('automatic AI scoring is still off', after?.autoScoring === false);

      const target = jobs.find((j) => j.title === 'Director of Product');
      if (target) {
        await post(`/jobs/${target.id}/status`, [['status', 'SAVED']]);
        const saved = await prisma.job.findUnique({ where: { id: target.id }, select: { status: true } });
        check('a status change is kept', saved?.status === 'SAVED');
      }
      // The restart: a new process over the same database.
      const restart = spawnSync(process.execPath, [process.argv[1] ?? '', AFTER_RESTART], { stdio: 'inherit', env: process.env });
      check('after a restart, in a new process', restart.status === 0, restart.status);
    } else {
      await init();
      const jobs = await prisma.job.findMany({ select: { status: true } });
      check('the jobs are still there, the saved one Saved', jobs.length > 0 && jobs.some((j) => j.status === 'SAVED'));
      const todayHtml = await (await get('/')).text();
      check('Today points at the new jobs to review', /view=unreviewed/.test(todayHtml) && !/Nothing needs you today/i.test(text(todayHtml)));
    }
    check('no AI call was made', (await prisma.aiCall.count()) === 0);
    check('no outside service was asked', outsideRequests().length === 0, outsideRequests());
    return report();
  } catch (err) {
    process.stderr.write(`first-run drill failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    return 1;
  }
}

function report(): number {
  const label = process.argv.includes(AFTER_RESTART) ? 'after restart' : 'first run';
  for (const c of checks) process.stdout.write(`${c.ok ? 'ok  ' : 'FAIL'} ${label}: ${c.name}${c.ok ? '' : ` ${JSON.stringify(c.detail ?? null)}`}\n`);
  const failed = checks.filter((c) => !c.ok).length;
  process.stdout.write(`${label}: ${checks.length - failed}/${checks.length} checks passed\n`);
  return failed === 0 ? 0 : 1;
}

void main().then(async (code) => {
  await prisma.$disconnect();
  process.exit(code);
});
