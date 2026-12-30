import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';
import { periodDays } from './intent';

/*
 * The question bank (fixtures/question-bank.json) asked of the assistant on
 * a disposable Postgres with synthetic records from many fields of work, and
 * every reply scored against what a correct one is (ADR 1084). Run it with
 *   npm run test:disposable -- run --migrate -- node --import tsx --import ./src/test-isolation-bootstrap.mjs --test src/assistant/question-bank.db.test.ts
 * ASSISTANT_BANK_REPORT=<file> writes the scored rows as JSON;
 * ASSISTANT_BANK_MEASURE_ONLY=1 measures without holding the result to the
 * floor (the "before" measurement). The numbers are a measure on synthetic
 * examples, never a success rate of real users.
 */

const TEST_URL = disposableRunUrl(process.env.ASSISTANT_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const MEASURE_ONLY = process.env.ASSISTANT_BANK_MEASURE_ONLY === '1';
const DAY_MS = 86_400_000;
const daysAgo = (n: number): Date => new Date(Date.now() - n * DAY_MS);
const dayOnly = (n: number): Date => new Date(`${daysAgo(n).toISOString().slice(0, 10)}T00:00:00Z`);

/** The share of the bank that must be answered, clarified or declined as expected. */
const FLOOR = 0.9;

interface Entry {
  id: string;
  need: string;
  lang: string;
  q: string;
  after?: string;
  class: 'answer' | 'clarify' | 'decline';
  expect: { kind: string; jobs?: string[] };
  heldOut?: boolean;
}

type Outcome = 'answered' | 'clarified' | 'declined' | 'missed' | 'wrong';

/** Reply kinds that say "I cannot" instead of answering: a miss when an answer was possible, never a wrong answer. */
const HOLDING_KINDS = new Set(['unclear', 'noCompany', 'periodEmpty', 'unsupported', 'language', 'refused', 'gone']);

/** The jobs a reply is about, by id. */
function jobsOf(body: { kind: string } & Record<string, unknown>): number[] {
  const b = body as Record<string, unknown>;
  if (body.kind === 'job') return [(b.view as { file: { job: { id: number } } }).file.job.id];
  if (Array.isArray(b.jobs)) return (b.jobs as { id: number }[]).map((j) => j.id);
  if (body.kind === 'waiting') return (b.view as { waiting: { row: { id: number } }[] }).waiting.map((w) => w.row.id);
  if (Array.isArray(b.items)) return [...new Set((b.items as { jobId: number | null }[]).map((i) => i.jobId).filter((x): x is number => x !== null))];
  return [];
}

function score(entry: Entry, body: { kind: string } & Record<string, unknown>, ids: Record<string, number>): Outcome {
  const want = entry.expect;
  const sameKind = body.kind === want.kind;
  const sameJobs = want.jobs === undefined || JSON.stringify([...jobsOf(body)].sort()) === JSON.stringify(want.jobs.map((k) => ids[k]!).sort());
  if (sameKind && sameJobs) return entry.class === 'answer' ? 'answered' : entry.class === 'clarify' ? 'clarified' : 'declined';
  if (HOLDING_KINDS.has(body.kind)) return 'missed';
  // An answer, a list or options that are not the expected ones: a reply that could mislead.
  return 'wrong';
}

type Db = typeof import('../db');
type Run = typeof import('../web/assistant-run');
type Answer = typeof import('./answer');

describe('the question bank on a disposable Postgres', { skip: ENABLED ? false : 'needs a disposable database (npm run test:disposable -- run --migrate -- …)' }, () => {
  let db: Db;
  let run: Run;
  let answer: Answer;
  const ids: Record<string, number> = {};
  const bank = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'question-bank.json'), 'utf8')) as { questions: Entry[] };

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    run = require('../web/assistant-run') as Run;
    answer = require('./answer') as Answer;
    const p = db.prisma;
    const board = await p.company.create({ data: { name: 'Synthetic boards', atsType: 'GREENHOUSE', atsToken: 'synthetic-bank' } });
    const mk = async (key: string, data: Record<string, unknown>) => {
      const j = await p.job.create({ data: { companyId: board.id, externalId: key, url: `https://example.invalid/${key}`, location: 'Israel', description: '', postedAt: daysAgo(40), techMatch: [], redFlags: [], ...data } as never });
      ids[key] = j.id;
    };
    await mk('monday-be', {
      title: 'Senior Backend Engineer', employer: 'monday.com', employerKey: 'monday com', status: 'APPLIED', appliedAt: daysAgo(15), pipelineStage: 'screen', fetchedAt: daysAgo(20), workplace: 'HYBRID',
      salaryMin: 30000, salaryMax: 38000, salaryCurrency: 'ILS', salaryPeriod: 'month',
      applicationNotes: 'Ask about the team size.',
      description: 'About\nWe build work OS.\n\nRequirements:\n• 5+ years of Node.js\n• Postgres at scale\n\nBenefits:\n• Lunch',
    });
    await mk('wix-fe', { title: 'Frontend Engineer', employer: 'Wix', employerKey: 'wix', status: 'APPLIED', appliedAt: daysAgo(30), fetchedAt: daysAgo(31) });
    await mk('wix-pm', { title: 'Product Manager', employer: 'Wix', employerKey: 'wix', status: 'SAVED', fetchedAt: daysAgo(10), workplace: 'REMOTE' });
    await mk('leumi-qa', { title: 'QA Lead', employer: 'Bank Leumi', employerKey: 'bank leumi', status: 'APPLIED', appliedAt: null, fetchedAt: daysAgo(12) });
    await mk('sheba-nurse', { title: 'Registered Nurse, Internal Medicine', employer: 'Sheba Medical Center', employerKey: 'sheba medical center', status: 'SAVED', fetchedAt: daysAgo(6), workplace: 'ONSITE', description: 'Shifts in the internal medicine ward. Israeli nursing licence.' });
    await mk('tnuva-acc', { title: 'Senior Accountant', employer: 'Tnuva', employerKey: 'tnuva', status: 'APPLIED', appliedAt: daysAgo(20), fetchedAt: daysAgo(25), applicationNotes: 'Referred by Rina. They close the books on the 5th.' });
    await mk('edu-teacher', { title: 'English Teacher, High School', employer: 'Ministry of Education', employerKey: 'ministry of education', status: 'SAVED', fetchedAt: daysAgo(4), workplace: 'HYBRID', salaryMin: 9000, salaryMax: 12000, salaryCurrency: 'ILS', salaryPeriod: 'month' });
    await mk('globex', { title: 'Data Engineer', employer: 'Globex', employerKey: 'globex', status: 'NEW', fetchedAt: daysAgo(3) });
    await mk('elbit-log', { title: 'Logistics Coordinator', employer: 'Elbit Systems', employerKey: 'elbit systems', status: 'APPLIED', appliedAt: daysAgo(40), pipelineStage: 'rejected', fetchedAt: daysAgo(45) });
    await mk('osem-driver', { title: 'Delivery Driver', employer: 'Osem', employerKey: 'osem', status: 'APPLIED', appliedAt: daysAgo(3), fetchedAt: daysAgo(5) });

    await p.jobStageEvent.create({ data: { jobId: ids['monday-be']!, fromStage: 'applied', toStage: 'screen', occurredOn: dayOnly(15), source: 'ui' } });
    const dana = await p.contact.create({ data: { name: 'Dana Recruiter', title: 'Talent Partner', companyName: 'monday.com', employerKey: 'monday com', kind: 'recruiter', email: 'dana@example.invalid', phone: '+972-50-000-0000' } });
    const rina = await p.contact.create({ data: { name: 'Rina Levi', title: 'HR Manager', companyName: 'Tnuva', employerKey: 'tnuva', kind: 'recruiter' } });
    await p.interaction.create({ data: { contactId: dana.id, jobId: ids['monday-be']!, at: dayOnly(14), channel: 'phone', direction: 'outbound', summary: 'Sent my CV.' } });
    const banker = await p.contact.create({ data: { name: 'Yossi Banker', companyName: 'Bank Leumi', employerKey: 'bank leumi', kind: 'hiring_manager' } });
    // The Monday of last week: inside last week whether the week starts on Sunday (Hebrew) or Monday.
    const sundayStart = periodDays('lastWeek', new Date().toISOString().slice(0, 10), true).from;
    const lastWeekMonday = new Date(new Date(`${sundayStart}T00:00:00Z`).getTime() + DAY_MS);
    await p.interaction.create({ data: { contactId: banker.id, jobId: ids['leumi-qa']!, at: lastWeekMonday, channel: 'meeting', direction: 'outbound', summary: 'Coffee about the QA lead role.' } });
    await p.interviewRound.create({ data: { jobId: ids['monday-be']!, name: 'HR screen', kind: 'hr', scheduledAt: new Date(Date.now() + 3 * DAY_MS), interviewers: 'Dana Recruiter', prep: 'Prepare the salary range.' } });
    await p.task.create({ data: { jobId: ids['tnuva-acc']!, contactId: rina.id, title: 'Call Rina back', dueOn: dayOnly(1) } });
    await p.task.create({ data: { jobId: ids['monday-be']!, title: 'Send Dana the portfolio link', dueOn: dayOnly(-2) } });
  });

  after(async () => {
    await db.prisma.$disconnect();
  });

  it('answers, clarifies or declines each question as expected, and never answers the wrong record', async () => {
    const byId = new Map(bank.questions.map((e) => [e.id, e]));
    const rows: { id: string; need: string; lang: string; class: string; heldOut: boolean; expected: string; got: string; outcome: Outcome }[] = [];
    for (const entry of bank.questions) {
      let context = answer.EMPTY_CONTEXT;
      if (entry.after) context = (await run.answerQuestion(byId.get(entry.after)!.q, answer.EMPTY_CONTEXT)).context;
      const reply = await run.answerQuestion(entry.q, context);
      const body = reply.body as unknown as { kind: string } & Record<string, unknown>;
      const outcome = score(entry, body, ids);
      const names = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
      rows.push({ id: entry.id, need: entry.need, lang: entry.lang, class: entry.class, heldOut: entry.heldOut === true, expected: `${entry.expect.kind} ${(entry.expect.jobs ?? []).join(',')}`, got: `${body.kind} ${jobsOf(body).map((i) => names[i]).join(',')}`, outcome });
    }
    const tally = (set: typeof rows) => {
      const count = (o: Outcome) => set.filter((r) => r.outcome === o).length;
      return { total: set.length, answered: count('answered'), clarified: count('clarified'), declined: count('declined'), missed: count('missed'), wrong: count('wrong') };
    };
    const summary = { ...tally(rows), tuned: tally(rows.filter((r) => !r.heldOut)), heldOut: tally(rows.filter((r) => r.heldOut)) };
    if (process.env.ASSISTANT_BANK_REPORT) writeFileSync(process.env.ASSISTANT_BANK_REPORT, JSON.stringify({ summary, rows }, null, 2));
    console.log(JSON.stringify(summary));
    for (const r of rows.filter((x) => x.outcome === 'missed' || x.outcome === 'wrong')) console.log(`${r.outcome}\t${r.id}\texpected ${r.expected}\tgot ${r.got}`);
    if (MEASURE_ONLY) return;
    assert.equal(summary.wrong, 0, 'no reply about the wrong record or of the wrong kind');
    assert.ok((summary.answered + summary.clarified + summary.declined) / summary.total >= FLOOR, `at least ${FLOOR * 100}% as expected`);
  });

  it('wrote nothing while answering the bank', async () => {
    const counts = await Promise.all([db.prisma.job.count(), db.prisma.contact.count(), db.prisma.interaction.count(), db.prisma.task.count(), db.prisma.interviewRound.count(), db.prisma.jobStageEvent.count()]);
    assert.deepEqual(counts, [10, 3, 2, 2, 1, 1]);
  });
});
