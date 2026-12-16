import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttestationRecord } from './attestations';
import { ATTESTATIONS_FORMAT, attestationGates } from './attestations';
import { fakeEnv, fakeFacts, type FakeEnv } from './fake-io';
import { ledgerProblems } from './ledger';
import { PREPARED_GATE_IDS } from './prepare';
import { runRelease, type RunOptions } from './pipeline';

/** Every attestation still open: a prepare run must not wait on any of them. */
const openRecord = (): AttestationRecord => ({ format: ATTESTATIONS_FORMAT, attestations: attestationGates().map((g) => ({ id: g.id, status: 'open' as const })) });

const prepareOptions = (env: FakeEnv, over: Partial<RunOptions> = {}): RunOptions => ({
  mode: 'prepare',
  commit: env.behave.commit,
  termSource: 'personal',
  identityKind: 'none',
  record: openRecord(),
  attestationFacts: fakeFacts(),
  stopAfter: 'privacy-local',
  ...over,
});

test('prepare run: measures the four pre-sign gates with every attestation still open, then stops before signing', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, prepareOptions(env));
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.equal(r.completed.at(-1), 'privacy-local');
  assert.equal(env.calls.some((c) => c.startsWith('signApp')), false, 'a prepare run never signs');
  for (const id of PREPARED_GATE_IDS) assert.ok(r.ledger.entries.some((e) => e.gate === id && e.ok), `${id} is measured`);
  assert.deepEqual(ledgerProblems(r.ledger), []);
});

test('prepare run: a failed privacy scan stops the run at privacy-local, and nothing after it is measured', () => {
  const env = fakeEnv({ privacyClean: false });
  const r = runRelease(env.io, prepareOptions(env));
  assert.equal(r.failed?.step, 'privacy-local');
  assert.equal(env.calls.some((c) => c.startsWith('signApp')), false);
});
