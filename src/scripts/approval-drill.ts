// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '../db';
import { ActionRefused } from '../approvals/policy';
import { ApprovalError, decideApproval, requestApproval, runApproved } from '../approvals/store';
import { recordEvent } from '../audit/store';
import { withCorrelation } from '../audit/correlation';
import { executorFor } from '../approvals/executors';
import { requestWeightsChange } from '../fit/store';
import { DEFAULT_FIT_WEIGHTS, weightsVersion } from '../fit/weighted';
import { getFitWeights, setFitWeights } from '../settings';
import { createClaim, editClaim, gateFacts, moveClaim, proposeClaimChange, toRecord } from '../claims/store';

/*
 * `npm run drill:approvals` (ADR 1004, spec §13.6): the approval queue and the
 * activity log against a real Postgres. The unit tests cover the pure rules;
 * this proves the guarantees that live in SQL — one row per idempotency key,
 * a yes only to the words shown, one run however many clicks.
 *
 * It writes approval and event rows, so `drill-guard.ts` lets it open a temporary
 * database or the one RENASKI_DRILL_DATABASE names, nothing else (ADR 1070).
 * CI runs it on the service database after `migrate deploy`.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);

async function expectError(run: () => Promise<unknown>, code: ApprovalError['code']): Promise<void> {
  await assert.rejects(run, (err: unknown) => err instanceof ApprovalError && err.code === code);
}

async function main(): Promise<void> {
  const tag = randomUUID();
  const ask = {
    action: 'email.draft.create' as const,
    target: 'job 1 (drill)',
    recipient: 'recruiter@example.com',
    title: 'Drill: draft to the recruiter',
    content: 'Hello — this is a drill draft.',
    reversible: true,
    idempotencyKey: `drill-${tag}`,
    requestedBy: 'worker' as const,
  };

  const first = await requestApproval(ask);
  const second = await requestApproval(ask);
  assert.equal(second.id, first.id, 'the same idempotency key is one approval');
  say('✓ asking twice is one approval');

  await assert.rejects(() => requestApproval({ ...ask, action: 'application.submit', idempotencyKey: `drill-${tag}-submit` }), ActionRefused);
  await assert.rejects(() => requestApproval({ ...ask, action: 'linkedin.automate', idempotencyKey: `drill-${tag}-li` }), ActionRefused);
  say('✓ submit and LinkedIn automation are refused outright');

  assert.deepEqual(await runApproved(first.id, async () => 'ran'), { ran: false, reason: 'not approved, or already running or done' });
  say('✓ a pending approval does not run');

  await expectError(() => decideApproval({ id: first.id, decision: 'approve', shownHash: 'f'.repeat(64) }), 'stale');
  say('✓ a yes to other words is refused');

  await decideApproval({ id: first.id, decision: 'approve', shownHash: first.contentHash });
  await expectError(() => decideApproval({ id: first.id, decision: 'approve', shownHash: first.contentHash }), 'not_allowed');
  say('✓ a second click on approve decides nothing');

  let runs = 0;
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () =>
      runApproved(first.id, async () => {
        runs += 1;
        return 'draft created (drill)';
      }),
    ),
  );
  assert.equal(runs, 1, 'five concurrent runs execute once');
  assert.equal(outcomes.filter((o) => o.ran).length, 1);
  assert.equal((await prisma.approval.findUniqueOrThrow({ where: { id: first.id } })).status, 'executed');
  say('✓ five concurrent runs execute once');

  const failing = await requestApproval({ ...ask, idempotencyKey: `drill-${tag}-fail` });
  await decideApproval({ id: failing.id, decision: 'approve', shownHash: failing.contentHash });
  const failed = await runApproved(failing.id, async () => {
    throw new Error('the server did not answer');
  });
  assert.deepEqual(failed, { ran: true, status: 'failed', result: 'the server did not answer' });
  assert.equal((await runApproved(failing.id, async () => 'again')).ran, false, 'a failed action is not retried');
  say('✓ a failed external action is not retried');

  const tampered = await requestApproval({ ...ask, idempotencyKey: `drill-${tag}-tamper` });
  await decideApproval({ id: tampered.id, decision: 'approve', shownHash: tampered.contentHash });
  await prisma.approval.update({ where: { id: tampered.id }, data: { content: 'Different words after the yes.' } });
  assert.deepEqual(await runApproved(tampered.id, async () => 'ran'), { ran: false, reason: 'content changed after approval' });
  assert.equal((await prisma.approval.findUniqueOrThrow({ where: { id: tampered.id } })).status, 'expired');
  say('✓ words changed after the yes void it');

  const salary = await requestApproval({
    ...ask,
    action: 'sensitive.disclose',
    idempotencyKey: `drill-${tag}-salary`,
    content: 'Expected salary: 40,000 ILS gross a month.',
    risks: [{ kind: 'salary', note: 'Salary expectation' }],
  });
  await expectError(() => decideApproval({ id: salary.id, decision: 'approve', shownHash: salary.contentHash }), 'verbatim_required');
  await decideApproval({ id: salary.id, decision: 'approve', shownHash: salary.contentHash, verbatimConfirmed: true });
  say('✓ salary needs the word-for-word confirmation');

  const correlation = `drill-${tag}`;
  await withCorrelation(() => recordEvent({ actor: 'user', action: 'secret.set', entityType: 'ai-key', entityId: 'anthropic_api', details: { apiKey: 'sk-ant-api03-SECRETSECRETSECRETSECRETSECRET', value: 'sk-ant-api03-SECRETSECRETSECRETSECRETSECRET' } }), correlation);
  const logged = await prisma.event.findMany({ where: { correlationId: correlation } });
  assert.equal(logged.length, 1);
  assert.equal(JSON.stringify({ ...logged[0], id: String(logged[0]!.id) }).includes('SECRET'), false, 'no secret in the activity log');
  const decided = await prisma.event.count({ where: { action: 'approval.decided', entityId: String(first.id) } });
  assert.equal(decided, 1, 'the decision is logged once');
  say('✓ the activity log holds references, never the secret');

  // ADR 1006: a system change to a verified fact waits for the person, then applies once.
  const claim = await createClaim({ type: 'achievement', canonicalText: `Drill ${tag}: cut costs by 20%`, employer: 'Drill Co', role: null, project: null, startDate: null, endDate: null, metrics: [], skills: [`drill-${tag}`], evidence: [], approvedVariants: [], sensitivity: 'normal', externalUseAllowed: true }, 'user');
  assert.equal((await gateFacts()).some((f) => f.term === `drill-${tag}`), false, 'a draft supports nothing');
  const verified = await moveClaim(claim.id, 'verify', claim.version);
  assert.equal((await gateFacts()).some((f) => f.term === `drill-${tag}`), true, 'a verified fact reaches the gate');
  const proposal = await proposeClaimChange(claim.id, { ...toRecord(verified), canonicalText: `Drill ${tag}: cut costs by 25%` }, 'ai');
  assert.equal(proposal.applied, false, 'an AI change to a verified fact is an approval');
  if (proposal.applied) throw new Error('unreachable');
  assert.equal((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).canonicalText, `Drill ${tag}: cut costs by 20%`, 'nothing changed before the yes');
  const claimAsk = await prisma.approval.findUniqueOrThrow({ where: { id: proposal.approvalId } });
  assert.match(claimAsk.content, /before: "Drill .*20%"[\s\S]*after: {2}"Drill .*25%"/);
  await decideApproval({ id: claimAsk.id, decision: 'approve', shownHash: claimAsk.contentHash });
  const applied = await runApproved(claimAsk.id, (row) => executorFor(row.action)!(row, claimAsk.id));
  assert.equal(applied.ran && applied.status, 'executed');
  const after = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id }, include: { versions: true } });
  assert.equal(after.canonicalText, `Drill ${tag}: cut costs by 25%`);
  assert.equal(after.verificationStatus, 'verified');
  assert.equal(after.versions.find((v) => v.version === after.version)?.approvalId, claimAsk.id);
  say('✓ an AI change to a verified fact waits for the yes, then applies once, versioned');

  const stale = await proposeClaimChange(claim.id, { ...toRecord(after), canonicalText: `Drill ${tag}: cut costs by 30%` }, 'ai');
  if (stale.applied) throw new Error('expected an approval');
  await editClaim(claim.id, { ...toRecord(after), canonicalText: `Drill ${tag}: cut costs by 26%` }, after.version);
  const staleAsk = await prisma.approval.findUniqueOrThrow({ where: { id: stale.approvalId } });
  await decideApproval({ id: staleAsk.id, decision: 'approve', shownHash: staleAsk.contentHash });
  const refused = await runApproved(staleAsk.id, (row) => executorFor(row.action)!(row, staleAsk.id));
  assert.equal(refused.ran && refused.status, 'failed', 'a change asked about an older version is not applied');
  assert.equal((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).canonicalText, `Drill ${tag}: cut costs by 26%`);
  say('✓ an approved change to a fact the person edited since is refused');

  // ADR 1012: a change of the fit weights waits for the yes, then applies once; the weights in place before are put back.
  const weightsBefore = await getFitWeights();
  const wanted = { ...DEFAULT_FIT_WEIGHTS, requirements: 40, freshness: 0 };
  const weightsAsk = await requestWeightsChange(wanted);
  if (weightsAsk.kind !== 'asked') throw new Error('expected an approval');
  assert.deepEqual(await getFitWeights(), weightsBefore, 'nothing changed before the yes');
  const weightsRow = await prisma.approval.findUniqueOrThrow({ where: { id: weightsAsk.approvalId } });
  assert.match(weightsRow.content, /requirements: \d+ → 40 {2}\(changed\)/);
  await decideApproval({ id: weightsRow.id, decision: 'approve', shownHash: weightsRow.contentHash });
  const weighted = await runApproved(weightsRow.id, (row) => executorFor(row.action)!(row, weightsRow.id));
  assert.equal(weighted.ran && weighted.status, 'executed');
  assert.deepEqual(await getFitWeights(), wanted);
  assert.equal(await prisma.event.count({ where: { action: 'scoring.weights.changed', afterRef: weightsVersion(wanted) } }) >= 1, true);
  assert.deepEqual(await requestWeightsChange(wanted), { kind: 'unchanged' });
  await setFitWeights(weightsBefore);
  say('✓ a change of the fit weights waits for the yes, then applies once');

  say('approval drill: all checks passed');
}

main()
  .catch((err) => {
    process.stderr.write(`approval drill FAILED: ${(err as Error).stack ?? String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
