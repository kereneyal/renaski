import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notarizationPlan, notaryProfileProblem, renderPlan } from './notarize';
import { ENV, readReleaseConfig } from './release';

const signing = readReleaseConfig({ [ENV.identity]: 'Developer ID Application: Example Person (ABCDE12345)', [ENV.teamId]: 'ABCDE12345' }).config!;

test('notarization plan: verify, sign the image, submit, staple, validate, assess, record the digest, in that order', () => {
  const plan = notarizationPlan({ app: '/a/Renaski.app', dmg: '/a/Renaski.dmg', profile: 'renaski-notary', signing });
  assert.deepEqual(plan.map((s) => s.id), ['verify-app', 'sign-dmg', 'submit', 'staple', 'validate', 'assess-dmg', 'assess-app', 'integrity']);
  assert.deepEqual(plan.find((s) => s.id === 'submit')!.command, ['xcrun', 'notarytool', 'submit', '/a/Renaski.dmg', '--keychain-profile', 'renaski-notary', '--wait', '--output-format', 'json']);
});

test('notarization plan: the rendered text names the team, never the person, and holds no credential flag', () => {
  const text = renderPlan(notarizationPlan({ app: '/a/Renaski.app', dmg: '/a/Renaski.dmg', profile: 'renaski-notary', signing }));
  assert.ok(!text.includes('Example Person'));
  assert.match(text, /\(ABCDE12345\)/);
  for (const flag of ['--password', '--apple-id', '--team-id', '--key ', '--issuer']) assert.ok(!text.includes(flag), flag);
});

test('notarization plan: a profile name is a name, and it is required', () => {
  assert.match(notaryProfileProblem(undefined) ?? '', /not set/);
  assert.match(notaryProfileProblem('a;b') ?? '', /not a profile name/);
  assert.equal(notaryProfileProblem('renaski-notary'), null);
});
