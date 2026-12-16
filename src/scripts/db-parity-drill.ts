import './drill-guard';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Prisma } from '../generated/prisma/client';
import { prisma, isUniqueViolation, retryOnUniqueViolation } from '../db';
import { jobSpend, loadAnswerTimes, loadPackSpend, loadRecentAttempts, loadSpendGroups, recentPackSpends, billedThisMonth } from '../ai-ledger';
import { createAnswer, editAnswer, moveAnswer } from '../answers/store';
import { AnswerFieldsSchema } from '../answers/model';
import { createClaim, editClaim, moveClaim, proposeClaimChange } from '../claims/store';
import { ClaimFieldsSchema } from '../claims/model';
import { createContact, createDraft, editContact, moveDraft, recordInteraction } from '../contacts/store';
import { ContactFieldsSchema } from '../contacts/model';
import { createSource } from '../career/store';
import { promoteCandidate } from '../discovery';
import { keepDocument } from '../documents/store';
import { decidePair, undoDecision } from '../duplicates/store';
import { createRound, savePrep, saveRehearsal } from '../interviews/store';
import { RoundFieldsSchema } from '../interviews/model';
import { deleteDismissed } from '../jobs/dismissed-store';
import { tryAdvisoryLock } from '../jobs/fetch-lock';
import { addCountsToDay, loadFunnel } from '../jobs/funnel-store';
import { createManualJob } from '../jobs/manual-job';
import { folderSummaries, jobsByFile, keepFolderLooks } from '../jobs/source-file-store';
import { packFiles } from '../pack/store';
import { createResume, listLatestKeywordTables, rescoreMatchKeywords, saveReviewAnswer, setDefaultResume } from '../resume/store';
import { createApplicants, createScreening } from '../screening/store';
import { moveSecretsOutOfDatabase } from '../secrets/migrate';
import { withGlobalWriteLock } from '../settings';
import { recordRefresh } from '../speakapp/inbox-store';
import { saveHiringBrief, savePack } from '../stories/store';
import { dumpDatabase, eraseDatabase, restoreDatabase } from '../backup/database';
import { summarize } from '../backup/format';
import { toDbBigInt } from '../fingerprint';

/*
 * Prisma 6 ↔ Prisma 7 parity (ADR 1071). Runs every raw query and every
 * transaction the application makes, the round trip of each data type and the
 * error codes the code reads, against a throwaway database, and writes one
 * canonical transcript. The same file runs on a Prisma 6 checkout (with the
 * `Prisma` import pointed at `@prisma/client`); the two transcripts must be
 * equal. The drill guard is the first import: no database but a temporary or a
 * named one is opened.
 *
 * Usage: DATABASE_URL=… APPLYPACK_DATA_DIR=… APPLYPACK_SECRET_STORE=file \
 *   tsx src/scripts/db-parity-drill.ts <out.json>
 *   tsx src/scripts/db-parity-drill.ts --compare <prisma6.json> <prisma7.json>
 */

const START = Date.now();
const NEAR_MS = 15 * 60_000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/;

/** A value with its type written beside it, so a Decimal is never read as a number, nor a Buffer as an array. */
function canon(v: unknown, depth = 0): unknown {
  if (depth > 12) return '<deep>';
  if (v === null) return null;
  if (v === undefined) return { $: 'undefined' };
  if (typeof v === 'bigint') return { $: 'bigint', v: v.toString() };
  if (typeof v === 'number') return Number.isInteger(v) ? v : { $: 'float', v: v.toPrecision(12) };
  if (typeof v === 'string') return ISO.test(v) && Math.abs(Date.parse(v) - START) < NEAR_MS ? '<now-iso>' : v;
  if (typeof v !== 'object') return v;
  if (v instanceof Date) return { $: 'Date', v: Math.abs(v.getTime() - START) < NEAR_MS ? '<now>' : v.toISOString() };
  if (Buffer.isBuffer(v)) return { $: 'Buffer', sha: sha(v) };
  if (v instanceof Uint8Array) return { $: 'Uint8Array', sha: sha(Buffer.from(v)) };
  const name = (v as object).constructor?.name;
  if (name === 'Decimal') return { $: 'Decimal', v: String(v) };
  if (v instanceof Map) return { $: 'Map', v: [...v.entries()].map(([k, x]) => [canon(k, depth + 1), canon(x, depth + 1)]) };
  if (v instanceof Set) return { $: 'Set', v: [...v].map((x) => canon(x, depth + 1)) };
  if (Array.isArray(v)) return v.map((x) => canon(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) out[k] = canon((v as Record<string, unknown>)[k], depth + 1);
  return out;
}

function sha(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex').slice(0, 16);
}

/** What the code reads off a failure: its class, its Prisma code and the database's own code. */
function failure(err: unknown): unknown {
  const e = err as { constructor?: { name?: string }; code?: unknown; meta?: Record<string, unknown> };
  const meta = e.meta ?? {};
  return {
    class: e.constructor?.name,
    code: e.code ?? null,
    dbCode: (meta.code as unknown) ?? (meta.driverAdapterError as { cause?: { originalCode?: unknown } } | undefined)?.cause?.originalCode ?? null,
    unique: isUniqueViolation(err),
  };
}

const transcript: { step: string; result: unknown }[] = [];
let failed = 0;

async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    transcript.push({ step: name, result: canon(await run()) });
  } catch (err) {
    failed++;
    transcript.push({ step: name, result: { threw: failure(err), message: String((err as Error).message).split('\n').slice(-1)[0] } });
  }
}

async function expectError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return { threw: false };
  } catch (err) {
    return failure(err);
  }
}

const POSTING = `We are hiring a backend engineer to build Go and PostgreSQL services. ${'You will own the API, the queue and the on-call rotation. '.repeat(6)}`;

/**
 * Where Prisma 7 answers otherwise, and why it does not matter (ADR 1071). Any
 * other step that differs fails the comparison.
 */
const KNOWN_DIFFERENCES: Record<string, string> = {
  'types: literals': 'a float8 Infinity reads as Infinity, where Prisma 6 read null; no call site selects one',
  'types: interval and void (unsupported by the Prisma 7 adapter; no call site reads one)': 'both refuse; Prisma 6 named the code "N/A"',
  'types: untyped parameters (what each driver infers)': 'pg sends a parameter untyped and Postgres must infer it; every call site gives it a context or a cast',
  'error: P2002 unique': 'the error also carries the database code; the Prisma code the code reads is the same',
  'tx: array form rolls back on a failure': 'the same P2002, with the database code beside it',
};

function compare(v6File: string, v7File: string): void {
  const read = (f: string) => (JSON.parse(readFileSync(f, 'utf8')) as { transcript: { step: string; result: unknown }[] }).transcript;
  const [a, b] = [read(v6File), read(v7File)];
  let unexplained = 0;
  if (a.length !== b.length) unexplained++;
  a.forEach((x, i) => {
    const y = b[i];
    if (!y || x.step !== y.step) return void unexplained++;
    if (JSON.stringify(x.result) === JSON.stringify(y.result)) return;
    const why = KNOWN_DIFFERENCES[x.step];
    if (!why) unexplained++;
    process.stdout.write(`${why ? 'known' : 'DIFFERS'}  ${x.step}${why ? ` — ${why}` : ''}\n`);
  });
  process.stdout.write(`parity: ${a.length} steps, ${unexplained} unexplained\n`);
  process.exitCode = unexplained === 0 ? 0 : 1;
}

async function main(): Promise<void> {
  if (process.argv[2] === '--compare') return compare(process.argv[3]!, process.argv[4]!);
  const out = process.argv[2];
  if (!out) throw new Error('usage: db-parity-drill.ts <out.json>');

  // ── Types: what the database sends back, and what a parameter becomes ──
  await step('types: literals', () =>
    prisma.$queryRaw`SELECT 1::int2 AS i2, 2::int4 AS i4, 9007199254740993::int8 AS i8, -5::int8 AS neg8, 12.345::numeric(10,3) AS num,
      1.5::float4 AS f4, 2.25::float8 AS f8, true AS b, 'x'::text AS t, 'c'::char(3) AS ch, '2026-01-02T03:04:05.678Z'::timestamptz AS tz,
      '2026-01-02 03:04:05.678'::timestamp AS ts, '2026-01-02'::date AS d, '03:04:05'::time AS tm, '\\x0102ff'::bytea AS by,
      '{"a":1,"b":[true,null]}'::json AS j, '{"a":1}'::jsonb AS jb, 'null'::jsonb AS jnull, ARRAY['a','b']::text[] AS ta, ARRAY[1,2]::int4[] AS ia,
      ARRAY[3]::int8[] AS ba, '00000000-0000-0000-0000-000000000001'::uuid AS u, NULL::int AS nul, count(*) AS cnt, sum(1::int) AS sumint,
      sum(1::int8) AS sumbig, avg(1) AS av, 'Infinity'::float8 AS inf`,
  );
  await step('types: interval and void (unsupported by the Prisma 7 adapter; no call site reads one)', () =>
    prisma.$queryRaw`SELECT '1 day'::interval AS iv, pg_sleep(0) AS v`,
  );
  await step('types: parameters', () => {
    const at = new Date('2026-03-04T05:06:07.890Z');
    return prisma.$queryRaw`SELECT ${1}::int AS n, ${1.5}::float8 AS f,
      ${BigInt('9007199254740993')}::int8 AS big, ${'s'}::text AS s, ${true}::bool AS b, ${at}::timestamp AS d,
      ${at}::timestamptz AS dtz, ${Buffer.from([1, 2, 255])}::bytea AS buf, ${[1, 2, 3]}::int[] AS arr, ${['a', 'b']}::text[] AS sarr,
      ${null}::text AS nul, ${JSON.stringify({ k: 'v' })}::jsonb AS js`;
  });
  await step('types: untyped parameters (what each driver infers)', () =>
    prisma.$queryRaw`SELECT pg_typeof(${1})::text AS int, pg_typeof(${1.5})::text AS float, pg_typeof(${new Date(0)})::text AS date, pg_typeof(${'s'})::text AS str`,
  );
  await step('types: parameter Date against timestamp(3) without zone', async () => {
    await prisma.$executeRawUnsafe('CREATE TEMP TABLE IF NOT EXISTS parity_t (at timestamp(3))');
    await prisma.$executeRaw`INSERT INTO parity_t VALUES (${new Date('2026-05-06T07:08:09.123Z')})`;
    return prisma.$queryRaw`SELECT at, at::text AS txt FROM parity_t`;
  });

  // Model round trip: BigInt beyond 2^53 and negative, Bytes, Json and the two Json nulls, DateTime, arrays.
  const company = await prisma.company.create({ data: { name: 'Parity Co', atsType: 'MANUAL', atsToken: 'parity-co', active: false, sourceConfig: { holds: 'rows', n: 1 } } });
  await step('model: Json, DbNull, JsonNull', async () => {
    const a = await prisma.company.update({ where: { id: company.id }, data: { sourceConfig: Prisma.JsonNull }, select: { sourceConfig: true } });
    const b = await prisma.company.update({ where: { id: company.id }, data: { sourceConfig: Prisma.DbNull }, select: { sourceConfig: true } });
    const c = await prisma.company.update({ where: { id: company.id }, data: { sourceConfig: [1, 'two', { three: null }, 4.5] }, select: { sourceConfig: true } });
    const isDbNull = await prisma.company.count({ where: { id: company.id, sourceConfig: { equals: Prisma.DbNull } } });
    const raw = await prisma.$queryRaw`SELECT "sourceConfig" FROM company WHERE id = ${company.id}`;
    return { a, b, c, isDbNull, raw };
  });
  const created = await createManualJob({ companyName: 'Parity Hire', title: 'Backend Engineer', url: 'https://example.test/jobs/1', location: 'Remote', description: POSTING }, { classify: false });
  const jobId = created.job.id;
  await step('model: BigInt, arrays, DateTime', async () => {
    const big = await prisma.job.update({ where: { id: jobId }, data: { descriptionSimhash: toDbBigInt(BigInt('0x8000000000000001')), techMatch: ['Go', 'PostgreSQL'], postedAt: new Date('2026-02-03T04:05:06.007Z') }, select: { descriptionSimhash: true, techMatch: true, postedAt: true } });
    const max = await prisma.job.update({ where: { id: jobId }, data: { descriptionSimhash: toDbBigInt(BigInt('0x7fffffffffffffff')) }, select: { descriptionSimhash: true } });
    const found = await prisma.job.count({ where: { descriptionSimhash: { gt: BigInt('9007199254740993') } } });
    const raw = await prisma.$queryRaw`SELECT "descriptionSimhash", "techMatch", "postedAt" FROM job WHERE id = ${jobId}`;
    return { big, max, found, raw };
  });
  const resume = await createResume({ name: 'Parity resume', sourceFilename: 'p.txt', mimeType: 'text/plain', original: Buffer.from([0, 1, 2, 250, 251, 252]), text: 'Go engineer\nPostgreSQL' });
  await step('model: Bytes', async () => {
    const r = await prisma.resume.findUniqueOrThrow({ where: { id: resume.id }, select: { original: true } });
    return { bytes: r.original, isBuffer: Buffer.isBuffer(r.original), length: r.original.length, raw: await prisma.$queryRaw`SELECT original FROM resume WHERE id = ${resume.id}` };
  });
  await step('model: Event id BigInt', () => prisma.event.findFirst({ orderBy: { id: 'desc' }, select: { id: true, action: true } }));
  await step('model: aggregate and groupBy', async () => ({
    agg: await prisma.job.aggregate({ _count: true, _max: { fitScore: true, descriptionSimhash: true }, _avg: { fitScore: true } }),
    group: await prisma.job.groupBy({ by: ['status'], _count: { _all: true }, orderBy: { status: 'asc' } }),
  }));

  // ── Errors the code reads ──
  await step('error: P2002 unique', () => expectError(() => prisma.company.create({ data: { name: 'Dup', atsType: 'MANUAL', atsToken: 'parity-co' } })));
  await step('error: P2025 not found', () => expectError(() => prisma.company.update({ where: { id: 999_999 }, data: { name: 'x' } })));
  await step('error: raw syntax', () => expectError(() => prisma.$queryRawUnsafe('SELEC 1')));
  await step('error: raw unique violation', () => expectError(() => prisma.$executeRaw`INSERT INTO company (name, "atsType", "atsToken", "updatedAt") VALUES ('d', 'MANUAL', 'parity-co', now())`));
  await step('error: retryOnUniqueViolation', async () => {
    let n = 0;
    return retryOnUniqueViolation(async () => {
      n++;
      if (n === 1) await prisma.company.create({ data: { name: 'Dup', atsType: 'MANUAL', atsToken: 'parity-co' } });
      return n;
    });
  });

  // ── Transactions: commit, rollback, isolation of the array form, timeout ──
  await step('tx: interactive rollback', async () => {
    const before = await prisma.company.count();
    const err = await expectError(() => prisma.$transaction(async (tx) => {
      await tx.company.create({ data: { name: 'Gone', atsType: 'MANUAL', atsToken: 'gone' } });
      throw new Error('roll back');
    }));
    return { err, same: (await prisma.company.count()) === before };
  });
  await step('tx: array form rolls back on a failure', async () => {
    const before = await prisma.company.count();
    const err = await expectError(() => prisma.$transaction([
      prisma.company.create({ data: { name: 'A', atsType: 'MANUAL', atsToken: 'arr-a' } }),
      prisma.company.create({ data: { name: 'Dup', atsType: 'MANUAL', atsToken: 'parity-co' } }),
    ]));
    return { err, same: (await prisma.company.count()) === before };
  });
  await step('tx: timeout', () => expectError(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_sleep(0.6)`;
    return tx.company.count();
  }, { timeout: 200 })));
  await step('tx: isolation level and raw inside', () => prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ level: string }[]>`SELECT current_setting('transaction_isolation') AS level`;
    return row;
  }, { isolationLevel: 'Serializable' }));
  await step('tx: global write lock', () => withGlobalWriteLock(async (tx) => tx.appSettings.count()));
  await step('tx: two writers queue on the lock', async () => {
    const order: string[] = [];
    await Promise.all([
      withGlobalWriteLock(async (tx) => { order.push('a-in'); await tx.$queryRaw`SELECT 1 FROM pg_sleep(0.3)`; order.push('a-out'); }),
      new Promise((r) => setTimeout(r, 50)).then(() => withGlobalWriteLock(async () => { order.push('b'); })),
    ]);
    return order;
  });

  // ── AI ledger ──
  const t0 = new Date(START - 60_000);
  await prisma.aiCall.createMany({
    data: [
      { at: t0, durationMs: 1200, engine: 'anthropic_api', model: 'm1', feature: 'resume-match', outcome: 'ok', billing: 'billed', inputTokens: 100, outputTokens: 50, costMicroUsd: 2_000_000_000, jobId, packId: null },
      { at: t0, durationMs: 800, engine: 'anthropic_api', model: 'm1', feature: 'resume-match', outcome: 'ok', billing: 'billed', inputTokens: 10, outputTokens: 5, costMicroUsd: 1_999_999_999, jobId },
      { at: t0, durationMs: 300, engine: 'local_api', model: 'q', feature: 'classifier', outcome: 'unparsed', billing: 'local', jobId },
      { at: t0, durationMs: 50, engine: 'local_api', model: 'q', feature: 'classifier', outcome: 'too_large', billing: 'local', viaFallback: true },
    ],
  });
  await step('ai: billedThisMonth', () => billedThisMonth(new Date(START)));
  await step('ai: loadRecentAttempts', () => loadRecentAttempts(new Date(START)));
  await step('ai: loadSpendGroups', () => loadSpendGroups(new Date(START - 86_400_000), new Date(START + 60_000)));
  await step('ai: loadAnswerTimes', () => loadAnswerTimes(['anthropic_api', 'local_api'], ['resume-match', 'classifier']));
  await step('ai: loadPackSpend', () => loadPackSpend(new Date(START - 86_400_000), new Date(START + 60_000)));
  await step('ai: recentPackSpends', () => recentPackSpends());
  await step('ai: jobSpend', () => jobSpend(jobId));

  // ── Answers, claims, contacts ──
  const claim = await createClaim(ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Led a team of 5' }), 'user');
  await step('claims: edit, move, propose', async () => {
    const edited = await editClaim(claim.id, ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Led a team of 6' }), claim.version);
    const verified = await moveClaim(claim.id, 'verify', edited.version);
    const proposed = await proposeClaimChange(claim.id, ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Led a team of 7' }), 'ai');
    const stale = await expectError(() => editClaim(claim.id, ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'x' }), 1));
    return { edited, verified, proposed, stale };
  });
  await step('answers: create, edit, move', async () => {
    const fields = AnswerFieldsSchema.parse({ question: 'Team?', topic: 'experience', text: 'I led a team of 6.', claimIds: [claim.id] });
    const a = await createAnswer(fields);
    const e = await editAnswer(a.id, { ...fields, text: 'I led a team of six.' }, a.version);
    const m = await moveAnswer(a.id, 'retire', e.answer.version);
    const gone = await expectError(() => moveAnswer(999_999, 'retire', 1));
    return { a, e, m, gone };
  });
  await step('contacts: edit, interaction, draft move', async () => {
    const fields = ContactFieldsSchema.parse({ name: 'Rina Parity', kind: 'recruiter', email: 'rina@example.test' });
    const c = await createContact(fields);
    const e = await editContact(c.id, { ...fields, title: 'Recruiter' }, c.version);
    await recordInteraction(c.id, { at: new Date('2026-04-01T10:00:00Z'), channel: 'email', direction: 'outbound', summary: 'Sent CV', jobId }, new Date('2026-04-08T10:00:00Z'));
    const d = await createDraft(c.id, { purpose: 'follow_up', text: 'Hello again', jobId });
    const approved = await moveDraft(d.id, 'approve', d.version);
    return { e, d, approved, interactions: await prisma.interaction.findMany({ where: { contactId: c.id } }), tasks: await prisma.task.findMany({ orderBy: { id: 'asc' } }) };
  });

  // ── Career, discovery, documents, duplicates ──
  await step('career: createSource', () => createSource('## EXPERIENCE\n\n## Lead engineer | Parity Co | 2020 – 2024\nVerified | Cut p99 latency by 40%\n', 'career.md'));
  const candidate = await prisma.companyCandidate.create({ data: { atsType: 'GREENHOUSE', atsToken: 'paritycand', name: 'Parity Candidate', source: 'parity' } });
  await step('discovery: promoteCandidate', async () => {
    await promoteCandidate(candidate.id);
    return { cand: await prisma.companyCandidate.findUnique({ where: { id: candidate.id }, select: { status: true, promotedAt: true } }), company: await prisma.company.findFirst({ where: { atsToken: 'paritycand' }, select: { name: true, active: true } }) };
  });
  await step('documents: keepDocument', () => keepDocument(jobId, { kind: 'resume', name: 'CV', origin: 'upload', sourceRef: null, fileName: 'cv.txt', mimeType: 'text/plain' }, Buffer.from('Go engineer'), 'Go engineer'));
  const other = await createManualJob({ companyName: 'Parity Hire', title: 'Senior Backend Engineer', url: 'https://example.test/jobs/2', location: 'Remote', description: POSTING }, { classify: false });
  await step('duplicates: decide and undo', async () => {
    const a = await prisma.job.findUniqueOrThrow({ where: { id: jobId }, select: { crossListedOfJobId: true } });
    const b = await prisma.job.findUniqueOrThrow({ where: { id: other.job.id }, select: { crossListedOfJobId: true } });
    const decided = await decidePair(jobId, other.job.id, 'different', { a: a.crossListedOfJobId, b: b.crossListedOfJobId });
    const row = await prisma.duplicateDecision.findFirst();
    const undone = row ? await undoDecision(row.id) : null;
    return { decided, row, undone };
  });

  // ── Interviews and stories ──
  const round = await createRound(jobId, RoundFieldsSchema.parse({ name: 'Screen', kind: 'screen', scheduledAt: new Date('2026-06-01T09:00:00Z'), followUps: 'Send sample' }), { task: true, zone: 'Asia/Jerusalem' });
  await step('interviews: round, prep, rehearsal', async () => {
    const prep = await savePrep(round.id, jobId, { model: 'm', roleSummary: 'r', fitPoints: 'f', likelyQuestions: 'q', suggestedStories: 's', gapsRisks: 'g', questionsToAsk: 'a' } as never, { careerItemIds: [1], researchIds: [] } as never);
    const prep2 = await savePrep(round.id, jobId, { model: 'm', roleSummary: 'r2', fitPoints: 'f', likelyQuestions: 'q', suggestedStories: 's', gapsRisks: 'g', questionsToAsk: 'a' } as never, { careerItemIds: [], researchIds: [] } as never);
    const reh = await saveRehearsal(round.id, jobId, null, 'Why us?', 'Because Go.', { model: 'm', structure: 's', relevance: 'r', strengths: 's', risky: 'r', missing: 'm', improved: 'i' } as never, { careerItemIds: [] } as never);
    return { round, prep, prep2, reh };
  });
  await step('stories: pack and hiring brief', async () => {
    const pack = await savePack(round.id, jobId, { model: 'm', audience: 'recruiter', interviewerName: null, interviewerRole: null, language: 'en', answerLength: 'short', brief: { need: 'n' }, pack: { stories: [] }, refs: { careerItemIds: [], claimIds: [] } } as never);
    const brief = await saveHiringBrief(jobId, { model: 'm', language: 'en' as never, brief: { positioning: { strengths: [] } } as never, refs: { careerItemIds: [], claimIds: [claim.id] } });
    return { pack, brief };
  });

  // ── Resumes and comparisons ──
  await step('resume: default, review answer', async () => {
    const second = await createResume({ name: 'Second', sourceFilename: 's.txt', mimeType: 'text/plain', original: Buffer.from('x'), text: 'x' });
    await setDefaultResume(second.id);
    const answers = await saveReviewAnswer(resume.id, 'Did you lead?', 'Yes');
    const none = await saveReviewAnswer(999_999, 'q', 'a');
    return { defaults: await prisma.resume.findMany({ select: { id: true, isDefault: true }, orderBy: { id: 'asc' } }), answers, none };
  });
  const match = await prisma.resumeMatch.create({
    data: { resumeId: resume.id, jobId, matchScore: 50, keywords: [{ term: 'Go', weight: 'must', status: 'present', primary: true }] as never, redFlags: [], actions: [], summary: 's', model: 'm', resumeText: 'Go engineer', breakdown: {} },
  });
  await step('resume: keyword tables and rescore', async () => ({
    tables: await listLatestKeywordTables(resume.id),
    rescored: await rescoreMatchKeywords(match.id, () => ({ keywords: null, detail: 'none' })),
    missing: await rescoreMatchKeywords(999_999, () => ({ keywords: null, detail: 'none' })),
  }));

  // ── Screening ──
  const screening = await createScreening({ jobId, title: 'Parity screen', postingText: POSTING, rubric: { version: 2, criteria: [] } as never, retainUntil: new Date('2027-01-01T00:00:00Z') });
  await step('screening: createApplicants', () => createApplicants(screening.id, [0, 1].map((i) => ({
    name: null, email: null, phone: null, sourceFilename: `a${i}.txt`, mimeType: 'text/plain', original: Buffer.from(`resume ${i}`), text: `resume ${i}`,
    redactedTextFor: (n: number) => `Applicant №${n}`, redactions: [], parseStatus: 'ok' as const, parseNote: null, sameAs: null, textHash: `h${i}`, simhash: toDbBigInt(i === 0 ? BigInt('0xffffffffffffffff') : BigInt(1)),
  }))));

  // ── Jobs: funnel, dismissed, folder ledger, packs, advisory locks ──
  await step('funnel: addCountsToDay twice, concurrently', async () => {
    await Promise.all([addCountsToDay(new Date(START), { fetched: 3, stored: 1 } as never), addCountsToDay(new Date(START), { fetched: 2 } as never)]);
    return prisma.funnelDay.findMany({ select: { counts: true } });
  });
  await step('funnel: loadFunnel', () => loadFunnel(new Date(START)));
  await step('dismissed: deleteDismissed', async () => {
    await prisma.job.update({ where: { id: other.job.id }, data: { status: 'DISMISSED', fetchedAt: new Date('2026-01-01T00:00:00Z') } });
    const n = await deleteDismissed(new Date('2026-02-01T00:00:00Z'));
    return { n, kept: await prisma.dismissedPosting.findMany({ select: { externalId: true, seenAt: true } }) };
  });
  await step('folder: keep looks, summaries, jobs by file', async () => {
    const at = new Date('2026-07-01T00:00:00Z');
    await prisma.job.update({ where: { id: jobId }, data: { sourceFile: 'a.json' } });
    const change = (relPath: string) => ({ relPath, size: 10, mtimeMs: at.getTime(), sha256: 'abc', kind: 'rows', status: 'done', detail: null, jobCount: 1, rowsRead: 2, turnedAway: 0, windowTurnedAway: 0, windowEndsAt: null, rulesKey: null });
    await keepFolderLooks([{ companyId: created.job.companyId, at, seen: ['a.json'], changes: [change('a.json'), change('b.json')] as never, rulesKey: 'k1' }]);
    await keepFolderLooks([{ companyId: created.job.companyId, at: new Date(at.getTime() + 40 * 86_400_000), seen: [], changes: [], rulesKey: 'k1' }]);
    return {
      files: await prisma.sourceFile.findMany({ orderBy: { relPath: 'asc' }, select: { relPath: true, goneAt: true, rulesKey: true, mtime: true } }),
      summaries: await folderSummaries(),
      byFile: await jobsByFile(created.job.companyId, ['a.json', 'b.json']),
    };
  });
  await step('pack: packFiles', async () => {
    const none = await packFiles(jobId);
    await prisma.applicationPack.create({ data: { jobId, trigger: 'manual', status: 'ready', docx: new Uint8Array([1, 2]), pdf: null } as never });
    return { none, one: await packFiles(jobId) };
  });
  await step('lock: advisory lock is single and released', async () => {
    const first = await tryAdvisoryLock(424242);
    const second = await tryAdvisoryLock(424242);
    await first?.release();
    const third = await tryAdvisoryLock(424242);
    await third?.release();
    return { first: first !== null, second: second !== null, third: third !== null };
  });

  // ── Settings, secrets, SpeakApp ──
  await step('secrets: moveSecretsOutOfDatabase', async () => {
    await prisma.appSettings.update({ where: { id: 1 }, data: { aiKeys: { anthropic_api: 'sk-parity-not-a-key' } } });
    return { moved: await moveSecretsOutOfDatabase(), after: await prisma.appSettings.findUnique({ where: { id: 1 }, select: { aiKeys: true, sourceKeys: true } }) };
  });
  await step('speakapp: recordRefresh', async () => {
    await recordRefresh(['r1', 'r2'], new Date('2026-08-01T00:00:00Z'));
    await recordRefresh(['r1'], new Date('2026-08-02T00:00:00Z'));
    return prisma.speakAppRecording.findMany({ orderBy: { recordingRef: 'asc' }, select: { recordingRef: true, firstSeenAt: true, lastSeenAt: true, state: true } });
  });

  // ── Backup: dump, erase, restore, and the rows read back the same ──
  // A 64-bit value beyond 2^53 does not survive the dump's JSON (json_agg read
  // back by JSON.parse) under either Prisma: recorded here so the two runs agree
  // on it, and kept apart from the round trip below.
  await step('backup: a BigInt beyond 2^53 in the dump (same under Prisma 6)', async () => {
    await prisma.job.update({ where: { id: jobId }, data: { descriptionSimhash: toDbBigInt(BigInt('1234567890123456789')) } });
    const dump = await dumpDatabase(prisma);
    const row = dump.tables.find((t) => t.name === 'job')?.rows.find((r) => (r as { id: number }).id === jobId) as { descriptionSimhash: unknown } | undefined;
    return { dumped: row?.descriptionSimhash, exact: String(row?.descriptionSimhash) === '1234567890123456789' };
  });
  await prisma.job.updateMany({ data: { descriptionSimhash: toDbBigInt(BigInt(12345)) } });
  await prisma.applicant.updateMany({ data: { simhash: toDbBigInt(BigInt(678)) } });
  await step('backup: dump, erase, restore', async () => {
    const before = await dumpDatabase(prisma);
    const digest = (d: typeof before) => d.tables.map((t) => [t.name, t.rows.length, sha(Buffer.from(JSON.stringify(t.rows).replace(/"\d{4}-\d\d-\d\dT[0-9:.]+(?:Z|[+-]\d\d:\d\d)?"/g, '"<ts>"').replace(/"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}"/g, '"<uuid>"')))]);
    const erased = await eraseDatabase(prisma);
    const restored = await restoreDatabase(prisma, { ...before, summary: summarize(before.tables) });
    const after = await dumpDatabase(prisma);
    return { schema: before.schema, erased, restored: restored.map((t) => [t.name, t.rows]), before: digest(before), same: JSON.stringify(digest(before)) === JSON.stringify(digest(after)) };
  });

  await step('shutdown: disconnect and reconnect', async () => {
    await prisma.$disconnect();
    return prisma.$queryRaw`SELECT 1 AS one`;
  });

  writeFileSync(out, `${JSON.stringify({ steps: transcript.length, threw: failed, transcript }, null, 1)}\n`);
  process.stdout.write(`parity drill: ${transcript.length} steps, ${failed} threw → ${out}\n`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  process.stderr.write(`parity drill failed: ${(err as Error).stack}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
