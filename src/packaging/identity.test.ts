import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TRANSITION_STEPS, identityProblems, isReverseDns, type Identity } from './identity';

const root = path.resolve(__dirname, '..', '..');
const shipped = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'identity.json'), 'utf8')) as Identity;
const clone = (): Identity => JSON.parse(JSON.stringify(shipped)) as Identity;
/** The record as it stood before the permanent identifier: the shape every negative case starts from. */
const localQa = (): Identity => ({ ...clone(), status: 'local-qa', appId: 'local.renaski.desktop', proposal: { appId: null, domain: null, domainOwner: null, ownershipDeclaredByOwner: false } });

test('identity: the shipped record is the permanent one the owner approved, and is sound for a release', () => {
  assert.equal(shipped.status, 'final');
  assert.equal(shipped.appId, 'io.github.kereneyal.renaski');
  assert.equal(shipped.proposal.appId, shipped.appId);
  assert.equal(shipped.proposal.basis, 'github-namespace');
  assert.equal(shipped.proposal.githubAccount, 'kereneyal');
  assert.equal(shipped.proposal.accountControlDeclaredByOwner, true);
  // A GitHub namespace is not a registered domain, and the record does not say it is.
  assert.equal(shipped.proposal.domain, null);
  assert.equal(shipped.proposal.domainOwner, null);
  assert.equal(shipped.proposal.ownershipDeclaredByOwner, false);
  assert.equal(shipped.productName, 'Renaski');
  assert.deepEqual(shipped.preserved, { dataFolders: ['Renaski Desktop', 'Renaski Desktop Dev'], keychainServices: ['Renaski-Desktop', 'Renaski-Desktop-Dev'] });
  assert.deepEqual(identityProblems(shipped), []);
  assert.deepEqual(identityProblems(shipped, { release: true }), []);
});

test('identity: a release build refuses a local-QA identity', () => {
  const local = localQa();
  assert.deepEqual(identityProblems(local), []);
  assert.match(identityProblems(local, { release: true }).join('|'), /needs a final identity/);
});

test('identity: reverse-DNS names', () => {
  assert.ok(isReverseDns('com.example.renaski'));
  for (const bad of ['renaski', 'Com.Example.App', 'com..app', 'com.-x.app', 'com.example.app.', '']) assert.equal(isReverseDns(bad), false, bad);
});

test('identity: a change of data folder or Keychain service is refused', () => {
  const a = clone(); a.preserved.dataFolders = ['Renaski'];
  assert.match(identityProblems(a).join('|'), /data folders changed/);
  const b = clone(); b.preserved.keychainServices = ['Renaski'];
  assert.match(identityProblems(b).join('|'), /Keychain services changed/);
});

test('identity: a final identity needs the owner declaration, a non-local name and the approved id', () => {
  const f = localQa(); f.status = 'final'; f.appId = 'com.example.renaski';
  assert.match(identityProblems(f).join('|'), /declared by the owner/);
  f.proposal = { appId: 'com.example.renaski', domain: 'example.com', domainOwner: 'Owner', ownershipDeclaredByOwner: true };
  assert.deepEqual(identityProblems(f, { release: true }), []);
  f.appId = 'com.other.renaski';
  assert.match(identityProblems(f).join('|'), /not under the declared domain|not the one the owner approved/);
  const local = localQa(); local.status = 'final';
  assert.match(identityProblems(local).join('|'), /not `local.`/);
});

test('identity: the GitHub-namespace basis is held to its account, its declaration and its truth', () => {
  const ok = (): Identity => ({ ...localQa(), status: 'final', appId: 'io.github.someone.renaski', proposal: { appId: 'io.github.someone.renaski', basis: 'github-namespace', domain: null, domainOwner: null, ownershipDeclaredByOwner: false, githubAccount: 'Someone', accountControlDeclaredByOwner: true } });
  assert.deepEqual(identityProblems(ok(), { release: true }), [], 'the login is matched case-insensitively');
  const claimsDomain = ok(); claimsDomain.proposal.domain = 'someone.github.io';
  assert.match(identityProblems(claimsDomain).join('|'), /claims no domain/);
  const claimsOwnership = ok(); claimsOwnership.proposal.ownershipDeclaredByOwner = true;
  assert.match(identityProblems(claimsOwnership).join('|'), /claims no domain/);
  const undeclared = ok(); undeclared.proposal.accountControlDeclaredByOwner = false;
  assert.match(identityProblems(undeclared).join('|'), /declared by the owner as one they control/);
  const noAccount = ok(); noAccount.proposal.githubAccount = null;
  assert.match(identityProblems(noAccount).join('|'), /declared by the owner as one they control/);
  const badLogin = ok(); badLogin.proposal.githubAccount = '-bad--login';
  assert.match(identityProblems(badLogin).join('|'), /declared by the owner as one they control/);
  const otherAccount = ok(); otherAccount.proposal.githubAccount = 'someone-else';
  assert.match(identityProblems(otherAccount).join('|'), /not under the namespace io\.github\.someone-else/);
  const bare = ok(); bare.appId = 'io.github.someone'; bare.proposal.appId = 'io.github.someone';
  assert.match(identityProblems(bare).join('|'), /not under the namespace/);
  const notGithub = ok(); notGithub.appId = 'com.someone.renaski'; notGithub.proposal.appId = 'com.someone.renaski';
  assert.match(identityProblems(notGithub).join('|'), /not under the namespace/);
  const unknown = ok(); (unknown.proposal as { basis: string }).basis = 'trust-me';
  assert.match(identityProblems(unknown).join('|'), /unknown identity basis/);
});

test('identity: a local-QA record may not drop the local prefix', () => {
  const x = localQa(); x.appId = 'com.example.renaski';
  assert.match(identityProblems(x).join('|'), /keeps the `local.` prefix/);
});

test('identity: the transition keeps the data and Keychain steps explicit', () => {
  assert.ok(TRANSITION_STEPS.length >= 4);
  assert.match(TRANSITION_STEPS.join('|'), /data folders and Keychain services are untouched/);
});
