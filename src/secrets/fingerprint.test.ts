import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, isFingerprint } from './fingerprint';

test('a channel secret becomes a fingerprint that names it without saying it (P0-3b)', () => {
  const token = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const fp = fingerprint(token);
  assert.match(fp, /^fp:[a-f0-9]{64}$/);
  assert.equal(fp, fingerprint(token), 'the same secret, the same fingerprint: the unique key still works');
  assert.notEqual(fp, fingerprint(`${token}x`));
  assert.equal(fp.includes('AAHdq'), false);
  assert.equal(isFingerprint(fp), true);
  assert.equal(isFingerprint(token), false);
  assert.equal(isFingerprint(null), false);
});
