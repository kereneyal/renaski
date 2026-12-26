import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SYSTEM_SID,
  linkFolderPath,
  linkFolderVerdict,
  linkRefusalMessage,
  parseAclAnswer,
  samePathText,
  sidFromWhoami,
  validSid,
  type LinkFolderFacts,
} from './pg-links';

const SID = 'S-1-5-21-1326781838-1725453237-3268527573-1003';
const OTHER = 'S-1-5-21-1326781838-1725453237-3268527573-1004';
const DATA = 'C:\\Users\\\u05d0\u05d9\u05d9\u05dcQA\\AppData\\Local\\Renaski Desktop';
const PKG = 'C:\\Users\\\u05d0\u05d9\u05d9\u05dcQA\\AppData\\Local\\Programs\\Renaski\\resources\\postgres';

const ours = (over: Partial<LinkFolderFacts> = {}): LinkFolderFacts => ({
  exists: true,
  link: false,
  owner: SID,
  protectedAcl: true,
  allowed: [SID, SYSTEM_SID],
  children: [],
  ...over,
});

describe('the junction folder Postgres is reached through on Windows (ADR 1076)', () => {
  it('is one folder per account in ProgramData, named by the SID', () => {
    assert.equal(linkFolderPath('C:\\ProgramData', SID), `C:\\ProgramData\\Renaski-${SID}`);
    assert.equal(linkFolderPath('C:\\ProgramData', 'S-1-12-1-1-2-3-4'), 'C:\\ProgramData\\Renaski-S-1-12-1-1-2-3-4');
  });

  it('has no path when ProgramData is missing, relative or not plain, or the SID is not one', () => {
    assert.equal(linkFolderPath(undefined, SID), null);
    assert.equal(linkFolderPath('ProgramData', SID), null);
    assert.equal(linkFolderPath('C:\\\u05e0\u05ea\u05d5\u05e0\u05d9\u05dd', SID), null);
    for (const bad of ['', 'S-1', 'S-1-5-21-..\\x', 'S-1-5-21-1-2-3-4\\..\\evil', 'Administrators']) assert.equal(validSid(bad), false, bad);
    assert.equal(linkFolderPath('C:\\ProgramData', 'S-1-5-21-1-2-3-4\\..\\evil'), null);
  });

  it('a folder that does not exist is made by the caller', () => {
    assert.deepEqual(linkFolderVerdict({ ...ours(), exists: false }, SID, { data: DATA }), { kind: 'absent' });
  });

  it('our own empty folder: the wanted links are made', () => {
    assert.deepEqual(linkFolderVerdict(ours(), SID, { pkg: PKG, data: DATA }), { kind: 'ours', make: ['pkg', 'data'], replace: [] });
  });

  it('links that already lead to the right folders are kept, in any spelling', () => {
    const facts = ours({ children: [{ name: 'data', junction: true, target: `\\\\?\\${DATA.toUpperCase()}\\` }] });
    assert.deepEqual(linkFolderVerdict(facts, SID, { data: DATA }), { kind: 'ours', make: [], replace: [] });
  });

  it('a link to another folder, or to nothing, is replaced (an app update, a restored data folder)', () => {
    const facts = ours({
      children: [
        { name: 'pkg', junction: true, target: 'C:\\Users\\x\\AppData\\Local\\Programs\\Renaski-old\\resources\\postgres' },
        { name: 'data', junction: true, target: null },
      ],
    });
    assert.deepEqual(linkFolderVerdict(facts, SID, { pkg: PKG, data: DATA }), { kind: 'ours', make: [], replace: ['pkg', 'data'] });
  });

  it('a link not wanted this start is left alone', () => {
    const facts = ours({ children: [{ name: 'pkg', junction: true, target: 'C:\\elsewhere' }] });
    assert.deepEqual(linkFolderVerdict(facts, SID, { data: DATA }), { kind: 'ours', make: ['data'], replace: [] });
  });

  it('a folder another account made is refused, never repaired: the trap the probe set', () => {
    const v = linkFolderVerdict(ours({ owner: OTHER, children: [{ name: 'pkg', junction: true, target: 'C:\\Users\\probeother\\trap' }] }), SID, { pkg: PKG });
    assert.equal(v.kind, 'refuse');
    assert.equal(v.kind === 'refuse' && v.reason, 'foreign-owner');
  });

  it('a folder that is a link, inherits its permissions, or lets anyone else in is refused', () => {
    const reason = (f: LinkFolderFacts) => {
      const v = linkFolderVerdict(f, SID, { data: DATA });
      return v.kind === 'refuse' ? v.reason : v.kind;
    };
    assert.equal(reason(ours({ link: true })), 'is-a-link');
    assert.equal(reason(ours({ owner: null })), 'foreign-owner');
    assert.equal(reason(ours({ protectedAcl: false })), 'inherits');
    assert.equal(reason(ours({ allowed: [SID, SYSTEM_SID, 'S-1-5-32-545'] })), 'extra-access');
    assert.equal(reason(ours({ allowed: [SID, 'S-1-1-0'] })), 'extra-access');
  });

  it('anything in the folder but our two junctions is refused', () => {
    for (const child of [
      { name: 'pkg', junction: false, target: null },
      { name: 'evil.dll', junction: false, target: null },
      { name: 'bin', junction: true, target: 'C:\\x' },
    ]) {
      const v = linkFolderVerdict(ours({ children: [child] }), SID, { data: DATA });
      assert.equal(v.kind === 'refuse' && v.reason, 'unexpected-entry', child.name);
    }
  });

  it('compares paths as Windows does, without being fooled by a prefix', () => {
    assert.ok(samePathText('\\\\?\\C:\\A\\B\\', 'c:\\a\\b'));
    assert.ok(samePathText('C:/A/B', 'C:\\A\\B'));
    assert.ok(!samePathText('C:\\A\\B2', 'C:\\A\\B'));
  });

  it('reads the SID off whoami whatever the account name looks like in the console code page', () => {
    assert.equal(sidFromWhoami(`"runnervm\\????QA","${SID}"\r\n`), SID);
    assert.equal(sidFromWhoami('"x","not a sid"'), null);
    assert.equal(sidFromWhoami(''), null);
  });

  it('reads PowerShell\'s ACL answer in each of its shapes', () => {
    assert.deepEqual(parseAclAnswer(`{"owner":"${SID}","protected":true,"allow":["${SID}","S-1-5-18"]}`), {
      owner: SID,
      protectedAcl: true,
      allowed: [SID, 'S-1-5-18'],
    });
    assert.deepEqual(parseAclAnswer(`{"owner":"${SID}","protected":false,"allow":"${SID}"}`)?.allowed, [SID]);
    assert.deepEqual(parseAclAnswer('{"owner":null,"protected":true,"allow":null}')?.allowed, []);
    assert.equal(parseAclAnswer('not json'), null);
    assert.equal(parseAclAnswer('{"owner":1}'), null);
  });

  it('the message says nothing was made, and who can clear a folder Renaski did not make', () => {
    const text = linkRefusalMessage(DATA, `C:\\ProgramData\\Renaski-${SID}`, 'foreign-owner', `owned by ${OTHER}`);
    assert.match(text, /Nothing was created or changed/);
    assert.match(text, /never changes or removes a folder it did not make/);
    assert.ok(text.includes(OTHER));
    assert.match(linkRefusalMessage(DATA, 'x', 'not-made', 'Access is\n denied'), /\(Windows said: Access is denied\)$/);
  });
});
