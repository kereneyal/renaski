import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVAILABLE, GATES, STAGES, gateGraphProblems, type Gate } from './model';

test('release model: the shipped gate graph has no circle, no forward need and no gate about an artifact that does not exist yet', () => {
  assert.deepEqual(gateGraphProblems(GATES), []);
  for (const stage of STAGES) assert.ok(GATES.some((g) => g.stage === stage), `${stage} has a gate`);
});

test('release model: every gate the old record needed is in a stage where its evidence can exist', () => {
  const stageOf = Object.fromEntries(GATES.map((g) => [g.id, g.stage]));
  assert.equal(stageOf['identity-final'], 'pre-build');
  assert.equal(stageOf['developer-id-signing'], undefined, 'signing is evidence of the signed app, not a precondition of the build');
  assert.equal(stageOf['signing-verified'], 'post-sign');
  assert.equal(stageOf['apple-acceptance'], 'post-notarization');
  assert.equal(stageOf['clean-user-install'], 'pre-distribution');
  // Nothing before signing is about a signed or notarized artifact.
  for (const g of GATES) assert.ok(AVAILABLE[g.stage].includes(g.artifact), g.id);
});

const g = (over: Partial<Gate> & { id: string }): Gate => ({ stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'owner', what: 'a gate for a test', ...over });

test('release model: the circle the old build had is refused (a pre-build gate about a signed app)', () => {
  assert.match(gateGraphProblems([g({ id: 'signed-before-build', stage: 'pre-build', artifact: 'signed-app', kind: 'machine', owner: undefined })]).join('|'), /does not exist at that stage/);
  assert.match(gateGraphProblems([g({ id: 'a', stage: 'pre-sign', kind: 'machine', owner: undefined, artifact: 'unsigned-app', needs: ['b'] }), g({ id: 'b', stage: 'post-sign', kind: 'machine', owner: undefined, artifact: 'signed-app' })]).join('|'), /which comes later/);
});

test('release model: gates that need each other in a circle, an unknown need and a duplicate are refused', () => {
  const p = gateGraphProblems([g({ id: 'a', needs: ['b'] }), g({ id: 'b', needs: ['a'] })]).join('|');
  assert.match(p, /in a circle: a -> b -> a|in a circle: b -> a -> b/);
  assert.match(gateGraphProblems([g({ id: 'a', needs: ['nope'] })]).join('|'), /does not exist/);
  assert.match(gateGraphProblems([g({ id: 'a' }), g({ id: 'a' })]).join('|'), /listed twice/);
});

test('release model: an attestation needs an owner, and a machine gate may not name one', () => {
  assert.match(gateGraphProblems([g({ id: 'a', owner: undefined })]).join('|'), /no owner/);
  assert.match(gateGraphProblems([g({ id: 'm', kind: 'machine', stage: 'pre-sign', artifact: 'unsigned-app' })]).join('|'), /cannot be attested/);
});
