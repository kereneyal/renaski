import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '../db';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { listRounds, listStories } from '../interviews/store';
import { confirmedItems } from '../career/store';
import { listClaims } from '../claims/store';
import { hiringName } from '../employer';
import { currentEmployerOf } from '../speakapp/employers';
import { localCalendarDay } from '../speakapp/grounding';
import { displayZone } from '../web/display-zone';
import { debriefBudget, draftSpeakAppDebrief } from '../speakapp/debrief';
import { checkDiagnostic, partialCapture, writePrivateFile, wipePrivateFile } from '../speakapp/private-capture';

/*
 * ONE paid debrief request, with the partial reply of a cut-off kept in a private file (hand-run, never CI).
 *
 *   DEBRIEF_DIAGNOSTIC_CONFIRM=one-paid-call npm run debrief:diagnostic -- --round 2 --transcript /path/sample-transcript.txt [--out DIR]
 *   npm run debrief:diagnostic -- --wipe /path/to/capture
 *
 * Strict single attempt, engine pinned to anthropic_api, thinking off. No retry, failover or recovery, and the
 * draft is never written to the database (the AI ledger row of the call is its only write). The transcript is
 * read from a file; the reply and the transcript are never logged. Prints numbers only.
 */

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const wipe = arg('wipe');
  if (wipe) {
    process.stdout.write(`${wipePrivateFile(wipe) ? 'wiped' : 'no such file'}\n`);
    return;
  }
  const roundId = Number(arg('round'));
  const transcriptFile = arg('transcript');
  if (!Number.isInteger(roundId) || roundId <= 0 || !transcriptFile || !existsSync(transcriptFile)) throw new Error('usage: --round <id> --transcript <file> [--out <dir>]');
  const guard = checkDiagnostic({ confirm: process.env.DEBRIEF_DIAGNOSTIC_CONFIRM, outDir: arg('out') ?? join(homedir(), 'Renaski-QA-data', 'debrief-diagnostic'), repoRoot: process.cwd() });
  if (!guard.ok) throw new Error(guard.why);
  const transcript = readFileSync(transcriptFile, 'utf8');
  const base = `round${roundId}-${createHash('sha256').update(transcript).digest('hex').slice(0, 8)}`;
  // One request per round and transcript, ever, from this script: a marker the person deletes on purpose.
  const marker = join(guard.outDir, `${base}.ran`);
  if (existsSync(marker)) throw new Error('this round and transcript were already tried; delete the .ran marker only with fresh approval');

  const round = (await listRounds()).find((r) => r.id === roundId);
  if (!round) throw new Error('no such round');
  const [careerItems, claims, stories] = await Promise.all([confirmedItems().catch(() => []), listClaims().catch(() => []), listStories().catch(() => [])]);
  const runtime = await getAiRuntime();
  const budget = debriefBudget(transcript);
  const model = runtime.modelFor('anthropic_api', budget.role);
  writePrivateFile(guard.outDir, `${base}.ran`, new Date().toISOString());

  const capture = partialCapture(guard.outDir, base, budget.maxTokens);
  let providerCalls = 0;
  const ai: Pick<AiRuntime, 'complete' | 'unparsed'> = {
    complete: async (req) => {
      providerCalls++;
      if (providerCalls > 1) return null; // a second request is refused here as well as in the chain
      return runtime.complete(req);
    },
    unparsed: (out) => runtime.unparsed(out),
  };
  const result = await draftSpeakAppDebrief(transcript, ai, { jobId: round.jobId }, {
    jobTitle: round.job.title,
    engine: 'anthropic_api',
    singleAttempt: true,
    onPartialReply: capture.onPartialReply,
    companyName: hiringName(round.job.employer, round.job.company),
    interviewDate: round.scheduledAt ? localCalendarDay(round.scheduledAt, displayZone()) : null,
    interviewers: round.interviewers,
    employers: careerItems.flatMap((item) => (item.employer ? [item.employer] : [])),
    currentEmployer: currentEmployerOf(careerItems),
    existingFacts: [...careerItems.map((i) => ({ text: i.text, employer: i.employer, role: i.role, startDate: i.startDate, endDate: i.endDate })), ...claims.map((c) => ({ text: c.canonicalText }))],
    existingStories: stories.map((s) => (s.title ? `${s.title}: ${s.situation || ''}` : s.situation || '')),
  });
  const cap = capture.result();
  const summary = {
    ok: result.ok,
    reason: result.ok ? null : result.reason,
    providerCalls,
    model,
    budget: budget.maxTokens,
    captured: cap.captured,
    draftFile: null as string | null,
    partial: cap.report && { ...cap.report, fields: cap.report.fields.map((f) => ({ field: f.field, kind: f.kind, complete: f.complete, chars: f.chars, items: f.items })) },
  };
  if (result.ok) summary.draftFile = writePrivateFile(guard.outDir, `${base}.draft.json`, JSON.stringify(result.debrief, null, 1));
  writePrivateFile(guard.outDir, `${base}.summary.json`, JSON.stringify(summary, null, 2));
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

main()
  .then(() => prisma.$disconnect())
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    process.stderr.write(`debrief-diagnostic: ${err instanceof Error ? err.message : 'failed'}\n`);
    void prisma.$disconnect().finally(() => process.exit(1));
  });
