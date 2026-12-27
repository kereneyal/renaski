/** @jsxImportSource hono/jsx */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';

(globalThis as unknown as { React: typeof React }).React = React;

/*
 * Interviews: the job picker offers the Jobs board's jobs, and a round can be
 * deleted with everything that hangs off it. Disposable Postgres only:
 *   npm run test:db
 */

const TEST_URL = disposableRunUrl(process.env.INTERVIEWS_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';

describe('Interviews picker and delete (disposable DB)', { skip: !ENABLED && 'run through npm run test:db' }, () => {
  let prisma: typeof import('../db').prisma;
  let app: typeof import('./app').app;
  const ORIGIN = { Origin: 'http://127.0.0.1', Host: '127.0.0.1' };
  const post = (path: string, fields: [string, string][] = []) =>
    app.request(path, { method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const options = (html: string) => {
    const select = html.slice(html.indexOf('name="jobId"'), html.indexOf('</select>', html.indexOf('name="jobId"')));
    return [...select.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
  };
  const ids: Record<string, number> = {};
  const id = (key: string): number => {
    const value = ids[key];
    if (value === undefined) throw new Error(`no job '${key}'`);
    return value;
  };

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.TZ = 'UTC';
    process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    (await import('../server-models.js')).setLocalServerDiscovery(false);
    prisma = (await import('../db.js')).prisma;
    const { runSeed } = await import('../seed.js');
    const { blankProfileInput, createProfile, setActiveProfile } = await import('../profiles.js');
    const { employerKey } = await import('../employer.js');
    app = (await import('./app.js')).app;
    await runSeed();
    const profile = await createProfile(blankProfileInput());
    await setActiveProfile(profile.id);

    const company = await prisma.company.create({ data: { name: 'Acme', atsType: 'GREENHOUSE', atsToken: 'acme-interviews-test' } });
    let n = 0;
    const job = async (key: string, data: Record<string, unknown>) => {
      n += 1;
      const row = await prisma.job.create({
        data: { companyId: company.id, externalId: `iv-${n}`, title: `Role ${key}`, url: `https://example.test/${n}`, location: 'Remote', description: 'x', postedAt: new Date(), ...data },
      });
      ids[key] = row.id;
      return row;
    };
    await job('applied', { status: 'APPLIED', appliedAt: new Date('2026-10-01T00:00:00Z'), fitScore: 80 });
    await job('saved', { status: 'SAVED', fitScore: 70 });
    await job('dismissed', { status: 'DISMISSED', fitScore: 90 });
    await job('muted', { status: 'NEW', employer: 'MutedCo', employerKey: employerKey('MutedCo') });
    await prisma.companyMute.create({ data: { key: employerKey('MutedCo')!, name: 'MutedCo' } });
    await job('copy', { status: 'NEW', crossListedOfJobId: id("applied") });
    await job('underFloor', { status: 'NEW', fitScore: 5 });
    await job('twinA', { status: 'NEW', title: 'DevOps Team Lead (BigBrain)' });
    await job('twinB', { status: 'NEW', title: 'DevOps Team Lead (BigBrain)' });
    // More newer postings than the old picker's 100: the applied and saved jobs must still be offered.
    for (let i = 0; i < 120; i++) await job(`filler${i}`, { status: 'NEW' });
  });

  after(async () => {
    await prisma?.$disconnect();
  });

  it('offers the board’s jobs: applied and saved kept, dismissed, muted, copies and under-floor left out, twins once', async () => {
    const offered = options(await (await app.request('/interviews')).text());
    assert.ok(offered.includes(id("applied")), 'applied job offered');
    assert.ok(offered.includes(id("saved")), 'saved job offered');
    assert.equal(offered.indexOf(id("applied")), 0, 'applied first');
    for (const gone of ['dismissed', 'muted', 'copy', 'underFloor']) assert.ok(!offered.includes(id(gone)), `${gone} not offered`);
    assert.equal([id("twinA"), id("twinB")].filter((id) => offered.includes(id)).length, 1, 'one line for the twins');
    assert.ok(offered.includes(id("filler0")) && offered.includes(id("filler119")), 'every new posting offered');
  });

  it('offers the job in ?job= even when the board does not show it', async () => {
    const html = await (await app.request(`/interviews?job=${id("dismissed")}`)).text();
    assert.ok(options(html).includes(id("dismissed")));
    assert.match(html, new RegExp(`<option value="${id("dismissed")}" selected`));
  });

  it('deletes a round from the list with its prep and follow-up tasks; the job stays; the act is logged', async () => {
    const created = await post('/interviews', [['jobId', String(id("applied"))], ['name', 'Smoke screening'], ['kind', 'screen'], ['thankYouTask', '1']]);
    assert.ok([302, 303].includes(created.status));
    const round = await prisma.interviewRound.findFirstOrThrow({ where: { name: 'Smoke screening' } });
    await prisma.task.create({ data: { title: 'Follow up', dueOn: new Date('2026-12-30T00:00:00Z'), interviewRoundId: round.id, jobId: id("applied") } });
    await prisma.interviewPrep.create({
      data: { roundId: round.id, jobId: id("applied"), version: 1, model: 't', roleSummary: '', fitPoints: '', likelyQuestions: '', suggestedStories: '', gapsRisks: '', questionsToAsk: '', evidenceRefs: '{}' },
    });
    const list = await (await app.request('/interviews')).text();
    assert.ok(list.includes(`action="/interviews/${round.id}/delete"`), 'delete offered on the list');
    assert.ok(list.includes('aria-label="Delete round Smoke screening"'));

    const res = await post(`/interviews/${round.id}/delete`);
    assert.ok([302, 303].includes(res.status));
    assert.equal(await prisma.interviewRound.count({ where: { id: round.id } }), 0);
    assert.equal(await prisma.task.count({ where: { interviewRoundId: round.id } }), 0);
    assert.equal(await prisma.interviewPrep.count({ where: { roundId: round.id } }), 0);
    assert.equal(await prisma.job.count({ where: { id: id("applied") } }), 1);
    assert.equal(await prisma.event.count({ where: { action: 'interview.deleted', entityId: String(round.id) } }), 1);
  });
});
