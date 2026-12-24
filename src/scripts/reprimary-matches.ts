import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Prisma } from '../generated/prisma/client';
import { logger } from '../logger';
import { prisma } from '../db';
import { inRunLocale } from '../run-locale';
import { planPrimaryCorrection, type CeilingFigures, type Correction } from '../resume/core-stack-backfill';
import { loadKeywordMatcher } from '../resume/keyword-matcher';
import { parseBriefResponse, readHardRequirements, type PostingBrief } from '../resume/prompts';
import { readBreakdown } from '../resume/score';
import { rescoreMatchKeywords } from '../resume/store';
import { ceilingFloor, reassessCeilingStop } from '../pack/gate';

/*
 * One-shot correction for PR 259 (core-stack.ts): comparisons stored before
 * it keep a `primary` mark the matcher no longer writes — a title term, or a
 * technology on a posting that is not hands-on technical work — and with it a
 * ceiling no edit can pass. Compare and the pack reuse the stored row (same
 * text, same prompt version), so nothing else ever corrects it.
 *
 * Per row: `planPrimaryCorrection` (pure) clears the marks `reconcilePrimary`
 * would not have written, and the row is re-scored through the write path a
 * keyword edit uses (`rescoreMatchKeywords`). Nothing else moves: statuses,
 * the person's levels and ignores, confirmed facts, the model's notes and the
 * suggestions stay as stored. A row whose stored number its own keywords no
 * longer give is skipped and listed, so no score moves for another reason.
 * A pack stopped on a low ceiling that read a corrected row is judged again by
 * the same gate (`reassessCeilingStop`): its sentence is rewritten, or the
 * stop is lifted. Nothing is prepared and nothing is queued.
 *
 * No AI call: the brief is the stored one, the matcher is the browser module.
 *
 * Usage (dry run is the default; it reads only):
 *   node dist/scripts/reprimary-matches.js [--report out.json]
 *   node dist/scripts/reprimary-matches.js --apply --journal j.json [--report out.json]
 *   node dist/scripts/reprimary-matches.js --rollback j.json
 * --apply writes every change in ONE transaction, and the journal (every
 * row's state before and after) before it commits. --rollback puts back each
 * row the journal holds, in one transaction, and refuses when any row has
 * changed since.
 */

const TX_TIMEOUT_MS = 10 * 60 * 1000;

interface Args {
  apply: boolean;
  journal: string | null;
  report: string | null;
  rollback: string | null;
}

function parseArgs(argv: string[]): Args {
  const value = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : null;
  };
  return { apply: argv.includes('--apply'), journal: value('--journal'), report: value('--report'), rollback: value('--rollback') };
}

interface MatchState {
  keywords: unknown;
  breakdown: unknown;
  matchScore: number;
}
interface PackState {
  stop: string | null;
  why: string | null;
}
interface Journal {
  writtenAt: string;
  matches: { id: number; before: MatchState; after: MatchState }[];
  packs: { id: number; before: PackState; after: PackState }[];
}

interface RowReport {
  matchId: number;
  jobId: number;
  kind: Correction['kind'];
  reason?: string;
  dropped?: string[];
  discipline?: string;
  before?: CeilingFigures;
  after?: CeilingFigures;
}
interface PackReport {
  packId: number;
  jobId: number;
  matchId: number;
  decision: 'same' | 'why' | 'cleared';
  why: string;
}

type Briefs = Map<number, { createdAt: Date; brief: PostingBrief }[]>;

/** The brief the comparison read: the newest stored for its job at or before it, else the newest. Never a model call. */
function briefFor(briefs: Briefs, jobId: number, at: Date): PostingBrief | null {
  const rows = briefs.get(jobId) ?? [];
  return (rows.find((r) => r.createdAt <= at) ?? rows[0])?.brief ?? null;
}

async function loadBriefs(): Promise<Briefs> {
  const rows = await prisma.postingBrief.findMany({ select: { jobId: true, createdAt: true, brief: true }, orderBy: { createdAt: 'desc' } });
  const out: Briefs = new Map();
  for (const r of rows) {
    const parsed = parseBriefResponse(JSON.stringify(r.brief));
    if (!parsed.ok) continue;
    out.set(r.jobId, [...(out.get(r.jobId) ?? []), { createdAt: r.createdAt, brief: parsed.data }]);
  }
  return out;
}

const matchState = (m: MatchState): MatchState => ({ keywords: m.keywords, breakdown: m.breakdown, matchScore: m.matchScore });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

async function run(args: Args): Promise<void> {
  const matcher = await loadKeywordMatcher();
  const briefs = await loadBriefs();
  const aiCallsBefore = await prisma.aiCall.count();
  const rows = await prisma.resumeMatch.findMany({
    select: { id: true, jobId: true, createdAt: true, matchScore: true, keywords: true, resumeText: true, redFlags: true, breakdown: true },
    orderBy: { id: 'asc' },
  });

  const reports: RowReport[] = [];
  const corrected = new Set<number>();
  let noBrief = 0;
  for (const row of rows) {
    const brief = briefFor(briefs, row.jobId, row.createdAt);
    if (!brief) noBrief++;
    const plan = planPrimaryCorrection(row, brief, matcher);
    const r: RowReport = { matchId: row.id, jobId: row.jobId, kind: plan.kind };
    if (plan.kind === 'skip') r.reason = plan.reason;
    if (plan.kind === 'unchanged' && plan.undecided) r.reason = 'undecided';
    if (plan.kind === 'unchanged' && plan.kept > 0 && !plan.undecided) r.reason = 'engineering-kept';
    if (plan.kind === 'correct') {
      Object.assign(r, { dropped: plan.dropped, discipline: plan.discipline, before: plan.before, after: plan.after });
      corrected.add(row.id);
    }
    reports.push(r);
  }

  const packs = await prisma.applicationPack.findMany({
    where: { status: 'stopped', stop: 'low-ceiling', matchId: { in: [...corrected] } },
    select: { id: true, jobId: true, matchId: true, stop: true, why: true, ceilingWaived: true },
  });
  const matchesById = new Map(rows.map((r) => [r.id, r]));
  const packPlans = (afterOf: (matchId: number) => { breakdown: unknown; hard: unknown } | null): PackReport[] =>
    packs.flatMap((p) => {
      const m = p.matchId === null ? null : afterOf(p.matchId);
      const breakdown = m ? readBreakdown(m.breakdown) : null;
      if (!m || !breakdown) return [];
      const next = reassessCeilingStop(p, { breakdown, hard: readHardRequirements(m.hard), minCeiling: ceilingFloor(p.ceilingWaived) });
      return [{ packId: p.id, jobId: p.jobId, matchId: p.matchId!, decision: next.kind, why: next.kind === 'same' ? (p.why ?? '') : next.why }];
    });

  let packReports: PackReport[];
  if (!args.apply) {
    // Dry run: the corrected breakdown is computed, never written.
    const hard = new Map((await prisma.resumeMatch.findMany({ where: { id: { in: [...corrected] } }, select: { id: true, hardRequirements: true } })).map((m) => [m.id, m.hardRequirements]));
    packReports = packPlans((id) => {
      const rep = reports.find((r) => r.matchId === id);
      const row = matchesById.get(id);
      const b = row ? readBreakdown(row.breakdown) : null;
      if (!rep?.after || !b) return null;
      return { breakdown: { ...b, score: rep.after.score, ceiling: rep.after.ceiling, primaryPresent: rep.after.primaryPresent, primaryTotal: rep.after.primaryTotal }, hard: hard.get(id) };
    });
  } else {
    if (!args.journal || existsSync(args.journal)) throw new Error('--apply needs --journal <a new file>: it is the rollback');
    const journal: Journal = { writtenAt: new Date().toISOString(), matches: [], packs: [] };
    packReports = await prisma.$transaction(
      async (tx) => {
        for (const id of corrected) {
          const held: { before: MatchState | null } = { before: null };
          await rescoreMatchKeywords(
            id,
            (match) => {
              // Planned again on the locked row: an edit since the read wins.
              const plan = planPrimaryCorrection(match, briefFor(briefs, match.jobId, match.createdAt), matcher);
              if (plan.kind !== 'correct') return { keywords: null, detail: null };
              held.before = matchState(match);
              return { keywords: plan.keywords, detail: null };
            },
            tx,
          );
          if (held.before) {
            const now = await tx.resumeMatch.findUniqueOrThrow({ where: { id }, select: { keywords: true, breakdown: true, matchScore: true } });
            journal.matches.push({ id, before: held.before, after: matchState(now) });
          }
        }
        const after = new Map(
          (await tx.resumeMatch.findMany({ where: { id: { in: journal.matches.map((m) => m.id) } }, select: { id: true, breakdown: true, hardRequirements: true } })).map((m) => [m.id, { breakdown: m.breakdown, hard: m.hardRequirements }]),
        );
        const planned = packPlans((id) => after.get(id) ?? null);
        for (const p of planned) {
          if (p.decision === 'same') continue;
          const was = packs.find((x) => x.id === p.packId)!;
          const next: PackState = { stop: p.decision === 'cleared' ? null : 'low-ceiling', why: p.why };
          const n = await tx.applicationPack.updateMany({ where: { id: p.packId, status: 'stopped', stop: 'low-ceiling', why: was.why }, data: next });
          if (n.count === 1) journal.packs.push({ id: p.packId, before: { stop: was.stop, why: was.why }, after: next });
        }
        writeFileSync(args.journal!, JSON.stringify(journal, null, 2), { flag: 'wx' });
        return planned;
      },
      { timeout: TX_TIMEOUT_MS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  const count = (pred: (r: RowReport) => boolean): number => reports.filter(pred).length;
  const summary = {
    mode: args.apply ? 'apply' : 'dry-run',
    examined: rows.length,
    affected: corrected.size,
    ceilingsCorrected: count((r) => r.kind === 'correct' && r.before!.ceiling !== r.after!.ceiling),
    scoresMoved: count((r) => r.kind === 'correct' && r.before!.score !== r.after!.score),
    unchanged: count((r) => r.kind === 'unchanged'),
    engineeringCeilingsKept: count((r) => r.reason === 'engineering-kept'),
    undecidedDiscipline: count((r) => r.reason === 'undecided'),
    skippedUnscored: count((r) => r.reason === 'unscored'),
    skippedDrift: count((r) => r.reason === 'drift'),
    withoutStoredBrief: noBrief,
    packsReassessed: packReports.length,
    eligibilityChanged: packReports.filter((p) => p.decision === 'cleared').length,
    stopSentenceRewritten: packReports.filter((p) => p.decision === 'why').length,
    aiCallsDuring: (await prisma.aiCall.count()) - aiCallsBefore,
  };
  if (args.report) writeFileSync(args.report, JSON.stringify({ summary, rows: reports.filter((r) => r.kind !== 'unchanged' || r.reason), packs: packReports }, null, 2));
  logger.info(summary, 'reprimary-matches: done');
  for (const r of reports.filter((x) => x.kind === 'correct')) {
    logger.info({ matchId: r.matchId, jobId: r.jobId, dropped: r.dropped, discipline: r.discipline, before: r.before, after: r.after }, 'reprimary-matches: correction');
  }
}

async function rollback(file: string): Promise<void> {
  const journal = JSON.parse(readFileSync(file, 'utf8')) as Journal;
  await prisma.$transaction(
    async (tx) => {
      for (const m of journal.matches) {
        const now = await tx.resumeMatch.findUnique({ where: { id: m.id }, select: { keywords: true, breakdown: true, matchScore: true } });
        if (!now || !same(matchState(now), m.after)) throw new Error(`comparison ${m.id} changed since the correction; nothing was rolled back`);
        await tx.resumeMatch.update({
          where: { id: m.id },
          data: { keywords: m.before.keywords as Prisma.InputJsonValue, breakdown: m.before.breakdown as Prisma.InputJsonValue, matchScore: m.before.matchScore },
        });
      }
      for (const p of journal.packs) {
        const n = await tx.applicationPack.updateMany({ where: { id: p.id, status: 'stopped', stop: p.after.stop, why: p.after.why }, data: p.before });
        if (n.count !== 1) throw new Error(`pack ${p.id} changed since the correction; nothing was rolled back`);
      }
    },
    { timeout: TX_TIMEOUT_MS },
  );
  logger.info({ matches: journal.matches.length, packs: journal.packs.length }, 'reprimary-matches: rolled back');
}

const args = parseArgs(process.argv.slice(2));
inRunLocale(() => (args.rollback ? rollback(args.rollback) : run(args)))
  .catch((err) => {
    logger.error({ err }, 'reprimary-matches: failed');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
