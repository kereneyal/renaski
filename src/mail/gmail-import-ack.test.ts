import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importFingerprint, type AckInput } from './gmail-import-ack';
import { SOURCE_PARSER_VERSION } from './gmail-import-sources';

/* The fingerprint decides whether an acknowledgement still counts. Pure: no database. */

const base: AckInput = {
  query: 'from:(jobs-alerts@indeed.com)',
  allowlist: { senders: ['jobs-alerts@indeed.com'], domains: [] },
  limits: { maxMessages: 50, maxCandidates: 50, maxImported: 25 },
};
const versions = { policy: 'gmail-import-v1', parser: 'gmail-sources-v1', relevance: 'high-confidence-only' };
const fp = (input: AckInput = base, v = versions) => importFingerprint(input, v);

describe('importFingerprint: an acknowledgement covers exactly the settings it was given for', () => {
  it('the same settings always give the same fingerprint, and the order of allowlist entries does not matter', () => {
    assert.equal(fp(), fp());
    const reordered: AckInput = { ...base, allowlist: { senders: ['b@x.test', 'a@x.test'], domains: [] } };
    const sorted: AckInput = { ...base, allowlist: { senders: ['a@x.test', 'b@x.test'], domains: [] } };
    assert.equal(fp(reordered), fp(sorted));
  });

  it('surrounding space in the query and the case of an address do not change it', () => {
    assert.equal(fp({ ...base, query: `  ${base.query} ` }), fp());
    assert.equal(fp({ ...base, allowlist: { senders: ['Jobs-Alerts@Indeed.com'], domains: [] } }), fp());
  });

  it('a change to the query cancels it', () => {
    assert.notEqual(fp({ ...base, query: 'from:(other@indeed.com)' }), fp());
  });

  it('adding or removing a sender or a domain cancels it', () => {
    assert.notEqual(fp({ ...base, allowlist: { senders: [...base.allowlist.senders, 'extra@linkedin.com'], domains: [] } }), fp());
    assert.notEqual(fp({ ...base, allowlist: { senders: [], domains: ['himalayas.app'] } }), fp());
  });

  it('a change to any limit cancels it', () => {
    assert.notEqual(fp({ ...base, limits: { ...base.limits, maxMessages: 10 } }), fp());
    assert.notEqual(fp({ ...base, limits: { ...base.limits, maxCandidates: 20 } }), fp());
    assert.notEqual(fp({ ...base, limits: { ...base.limits, maxImported: 5 } }), fp());
  });

  it('a new parser version, relevance policy or policy version cancels it', () => {
    assert.notEqual(fp(base, { ...versions, parser: 'gmail-sources-v2' }), fp());
    assert.notEqual(fp(base, { ...versions, relevance: 'some-other-policy' }), fp());
    assert.notEqual(fp(base, { ...versions, policy: 'gmail-import-v2' }), fp());
  });

  it('the fingerprint is a hash: the query and the addresses are not in it', () => {
    const value = fp();
    assert.match(value, /^[0-9a-f]{64}$/);
    assert.ok(!value.includes('indeed'));
    assert.ok(!value.includes('jobs-alerts'));
  });
});

describe('v3 parser: acknowledgements made under v1 or v2 are no longer valid', () => {
  it('the current parser version is gmail-sources-v4, and v1 and v2 acknowledgements fingerprint differently', () => {
    assert.equal(SOURCE_PARSER_VERSION, 'gmail-sources-v4');
    const current = importFingerprint(base, { ...versions, parser: SOURCE_PARSER_VERSION });
    assert.notEqual(importFingerprint(base, { ...versions, parser: 'gmail-sources-v1' }), current);
    assert.notEqual(importFingerprint(base, { ...versions, parser: 'gmail-sources-v2' }), current);
  });
});
