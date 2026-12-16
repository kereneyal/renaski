import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APPROVAL_STATUSES, canonicalJson, contentHash, isFinal, nextStatus } from './state';

describe('approval life (ADR 1004)', () => {
  it('moves pending → approved → executed', () => {
    assert.equal(nextStatus('pending', 'approve'), 'approved');
    assert.equal(nextStatus('approved', 'run'), 'executed');
    assert.equal(nextStatus('approved', 'fail'), 'failed');
  });

  it('never runs a pending, rejected or finished approval', () => {
    for (const s of ['pending', 'rejected', 'executed', 'failed', 'expired'] as const) assert.equal(nextStatus(s, 'run'), null, s);
  });

  it('a final status does not move again: a failed action is asked for anew, not retried', () => {
    for (const s of APPROVAL_STATUSES.filter(isFinal)) for (const m of ['approve', 'reject', 'expire', 'run', 'fail'] as const) assert.equal(nextStatus(s, m), null, `${s} ${m}`);
  });

  it('hashes the same content the same, whatever the key order', () => {
    assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
    const one = contentHash({ action: 'email.draft.create', target: 'job 1', recipient: 'a@b.c', content: 'Hello' });
    assert.equal(one, contentHash({ content: 'Hello', recipient: 'a@b.c', target: 'job 1', action: 'email.draft.create' }));
    assert.match(one, /^[a-f0-9]{64}$/);
  });

  it('a changed word, recipient or target is a different hash', () => {
    const base = { action: 'email.draft.create', target: 'job 1', recipient: 'a@b.c', content: 'Hello' };
    const h = contentHash(base);
    assert.notEqual(h, contentHash({ ...base, content: 'Hello!' }));
    assert.notEqual(h, contentHash({ ...base, recipient: 'x@b.c' }));
    assert.notEqual(h, contentHash({ ...base, target: 'job 2' }));
  });
});
