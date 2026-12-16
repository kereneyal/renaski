import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseNotaryResult, parseSpctl, parseStapleResult, parseStaplerValidate } from './apple-output';

const fx = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'apple', name), 'utf8');

test('notarytool: only a well-formed Accepted with a clean exit is acceptance', () => {
  assert.equal(parseNotaryResult(fx('notarytool-accepted.json'), 0).kind, 'accepted');
  assert.deepEqual(parseNotaryResult(fx('notarytool-invalid.json'), 0), { kind: 'rejected', id: '7a1f2c9e-0d3b-4c55-9a1e-3b6f1d0c8e42', status: 'Invalid' });
  assert.equal(parseNotaryResult(fx('notarytool-in-progress.json'), 0).kind, 'in-progress');
});

test('notarytool: a reply that is not the right shape is an invalid response, never a pass', () => {
  assert.equal(parseNotaryResult(fx('notarytool-garbled.txt'), 1).kind, 'invalid-response');
  assert.equal(parseNotaryResult('', 0).kind, 'invalid-response');
  assert.equal(parseNotaryResult('{"status":"Accepted"}', 0).kind, 'invalid-response');
  assert.equal(parseNotaryResult('{"id":"not-a-uuid","status":"Accepted"}', 0).kind, 'invalid-response');
  assert.equal(parseNotaryResult('{"id":"2efe2717-52ef-43a5-96dc-0797e4ca1041","status":"Approved"}', 0).kind, 'invalid-response');
  assert.match((parseNotaryResult(fx('notarytool-accepted.json'), 1) as { why: string }).why, /exited 1/);
});

test('stapler: the worked-line is required, and a missing ticket is a failure', () => {
  assert.equal(parseStapleResult(fx('stapler-staple-ok.txt'), 0).ok, true);
  assert.equal(parseStaplerValidate(fx('stapler-validate-ok.txt'), 0).ok, true);
  const missing = parseStaplerValidate(fx('stapler-validate-missing.txt'), 65);
  assert.equal(missing.ok, false);
  assert.match(missing.why ?? '', /Processing|ticket/);
  assert.equal(parseStaplerValidate(fx('stapler-validate-ok.txt'), 1).ok, false);
  assert.equal(parseStapleResult('', 0).ok, false);
});

test('Gatekeeper: accepted AND notarized; rejected, merely signed, or a failed exit are not enough', () => {
  assert.equal(parseSpctl(fx('spctl-accepted.txt'), 0).ok, true);
  assert.equal(parseSpctl(fx('spctl-rejected.txt'), 3).ok, false);
  assert.match(parseSpctl(fx('spctl-accepted-not-notarized.txt'), 0).why ?? '', /not as a notarized Developer ID/);
  assert.equal(parseSpctl(fx('spctl-accepted.txt'), 3).ok, false);
  assert.equal(parseSpctl('', 0).ok, false);
});
