import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildEvent, looksLikeSecret, scrubDetails, MAX_DETAILS } from './event';

describe('activity log rows (ADR 1003)', () => {
  it('keeps who, what and which row, as strings', () => {
    const row = buildEvent({ actor: 'user', action: 'approval.decided', entityType: 'approval', entityId: 7, details: { decision: 'approve' } });
    assert.equal(row.entityId, '7');
    assert.deepEqual(row.details, { decision: 'approve' });
    assert.equal(row.correlationId, null);
  });

  it('drops a detail whose key names a secret or a body of text', () => {
    const details = scrubDetails({ apiKey: 'x', botToken: 'y', resumeText: 'z', content: 'c', prompt: 'p', kind: 'claim.change' });
    assert.deepEqual(details, { kind: 'claim.change' });
  });

  it('drops a value shaped like a credential whatever its key', () => {
    assert.equal(scrubDetails({ note: 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }), null);
    assert.equal(scrubDetails({ where: 'https://discord.com/api/webhooks/123/abc' }), null);
    assert.equal(scrubDetails({ chat: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' }), null);
    assert.equal(scrubDetails({ auth: 'Bearer abc' }), null);
  });

  it('drops long text and keeps at most a dozen details', () => {
    assert.equal(scrubDetails({ note: 'a '.repeat(100) }), null);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    assert.equal(Object.keys(scrubDetails(many) ?? {}).length, MAX_DETAILS);
  });

  it('drops objects, arrays and non-finite numbers', () => {
    assert.equal(scrubDetails({ a: { b: 1 }, c: [1], d: Number.NaN }), null);
  });

  it('keeps a sha256 as a reference and redacts a key put in a reference', () => {
    const hash = 'a'.repeat(64);
    assert.equal(buildEvent({ actor: 'system', action: 'backup.created', afterRef: hash }).afterRef, hash);
    assert.equal(buildEvent({ actor: 'system', action: 'secret.set', afterRef: 'sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' }).afterRef, '[redacted]');
  });

  it('tells a secret from an ordinary phrase', () => {
    assert.equal(looksLikeSecret('Senior backend engineer'), false);
    assert.equal(looksLikeSecret('approval 12'), false);
  });
});

describe('mailbox audit events (ADR 1041, gap 1)', () => {
  it('records a connect outcome with nothing but the outcome', () => {
    // The exact payload the callback route passes on success.
    const row = buildEvent({ actor: 'user', action: 'mailbox.connect', entityType: 'gmail', details: { outcome: 'ok' } });
    assert.equal(row.action, 'mailbox.connect');
    assert.equal(row.entityType, 'gmail');
    assert.deepEqual(row.details, { outcome: 'ok' });
    assert.equal(row.beforeRef, null);
    assert.equal(row.afterRef, null);
  });

  it('records a read outcome and a message count only', () => {
    // The exact payload the scan route passes on success.
    const row = buildEvent({ actor: 'user', action: 'mailbox.read', entityType: 'gmail', details: { outcome: 'ok', messages: 7 } });
    assert.equal(row.action, 'mailbox.read');
    assert.deepEqual(row.details, { outcome: 'ok', messages: 7 });
  });

  it('records a failure generically, with no vendor message', () => {
    const row = buildEvent({ actor: 'user', action: 'mailbox.read', entityType: 'gmail', details: { outcome: 'failed' } });
    assert.deepEqual(row.details, { outcome: 'failed' });
  });

  it('drops a token, an authorization code or a body if a careless call site passes one', () => {
    // The scrubber is the second line of defence: a key naming a token, an
    // authorization or a body, or a credential-shaped value, never survives.
    const row = buildEvent({
      actor: 'user',
      action: 'mailbox.read',
      entityType: 'gmail',
      details: {
        outcome: 'ok',
        messages: 3,
        body: 'Dear candidate, we would like to...',
        accessToken: 'ya29.A0ARrdaM0REDACTEDREDACTEDREDACTEDREDACTED',
        refreshToken: '1//0gabcdefREDACTEDREDACTEDREDACTEDREDACTED',
        authorizationCode: '4/0AX4XfabcdefREDACTEDREDACTEDREDACTED',
      },
    });
    assert.deepEqual(row.details, { outcome: 'ok', messages: 3 });
  });

  it('drops a whole mail body carried as a value under a bland key', () => {
    // A body long enough to be text, or a credential-shaped value, is dropped
    // whatever its key; identifying short fields are kept out at the call site.
    assert.equal(scrubDetails({ note: 'Dear candidate, '.repeat(12) }), null);
  });
});

describe('mailbox audit call sites carry no sensitive field (ADR 1041)', () => {
  // A static guard, in the spirit of gmail-safety.test.ts: the route must pass
  // only an outcome and a count. The first line of defence is the call site —
  // identifying fields (subject, sender, recipients, message-id) are not caught
  // by the generic scrubber, which allows e.g. a research subject elsewhere.
  const ALLOWED_DETAIL_KEYS = new Set(['outcome', 'messages']);
  const FORBIDDEN = /\b(subject|sender|recipient|recipients|snippet|messageId|message[-_]?id|body|token|refreshToken|accessToken|authorizationCode|authorization|credential|secret|address|email)\b/;

  const routesPath = path.join(__dirname, '..', 'web', 'routes', 'settings.tsx');
  const source = readFileSync(routesPath, 'utf8');
  const calls = [...source.matchAll(/recordEvent\(\{[^;]*?action:\s*'(mailbox\.[a-z]+)'[^;]*?\}\)/g)];

  it('wires both mailbox actions from the settings route', () => {
    const actions = calls.map((m) => m[1]).sort();
    assert.ok(actions.includes('mailbox.connect'), 'mailbox.connect is recorded');
    assert.ok(actions.includes('mailbox.read'), 'mailbox.read is recorded');
    assert.ok(calls.length >= 4, 'each action records both an ok and a failed outcome');
  });

  it('passes only outcome and a count — never a subject, sender, body, id or credential', () => {
    for (const [call] of calls) {
      const details = call.match(/details:\s*\{([^}]*)\}/);
      const body = details?.[1];
      assert.ok(body !== undefined, `a mailbox event carries a details object: ${call}`);
      assert.ok(!FORBIDDEN.test(body), `no forbidden field in: ${body}`);
      const keys = [...body.matchAll(/([a-zA-Z]+):/g)].map((m) => m[1]);
      for (const key of keys) assert.ok(key !== undefined && ALLOWED_DETAIL_KEYS.has(key), `unexpected detail key "${key}"`);
    }
  });
});
