import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContactFieldsSchema, DraftFieldsSchema, draftEditable, draftHash, draftSkeletonParams, isDraftApproved, linkAddress, nextDraftStatus, parseDay } from './model';

test('a contact: an email must be one, a profile is an http(s) link or nothing', () => {
  const base = { name: 'Dana Levi', kind: 'recruiter' };
  assert.equal(ContactFieldsSchema.safeParse({ ...base, email: 'dana@example.com' }).success, true);
  assert.equal(ContactFieldsSchema.safeParse({ ...base, email: 'not-mail' }).success, false);
  assert.equal(ContactFieldsSchema.parse({ ...base, profileUrl: 'javascript:alert(1)' }).profileUrl, null);
  assert.equal(ContactFieldsSchema.parse({ ...base, profileUrl: 'https://example.com/in/dana' }).profileUrl, 'https://example.com/in/dana');
  assert.equal(ContactFieldsSchema.safeParse({ kind: 'recruiter', name: ' ' }).success, false);
});

test('a do-not-contact reason is kept only with the flag', () => {
  const c = ContactFieldsSchema.parse({ name: 'A', kind: 'agency', doNotContact: false, doNotContactReason: 'spam' });
  assert.equal(c.doNotContactReason, null);
  assert.equal(ContactFieldsSchema.parse({ name: 'A', kind: 'agency', doNotContact: true, doNotContactReason: 'asked me not to' }).doNotContactReason, 'asked me not to');
});

test('draft moves; do-not-contact refuses everything that leads toward sending', () => {
  assert.equal(nextDraftStatus('draft', 'approve', false), 'approved');
  assert.equal(nextDraftStatus('approved', 'mark_sent', false), 'sent');
  assert.equal(nextDraftStatus('draft', 'mark_sent', false), null, 'only an approved draft is sent');
  assert.equal(nextDraftStatus('sent', 'unapprove', false), null, 'a sent draft is a record');
  assert.equal(nextDraftStatus('draft', 'approve', true), null);
  assert.equal(nextDraftStatus('approved', 'mark_sent', true), null);
  assert.equal(nextDraftStatus('approved', 'unapprove', true), 'draft');
  assert.equal(draftEditable('sent'), false);
  assert.equal(draftEditable('approved'), true);
});

test('an approval binds to the exact words', () => {
  const text = 'Hi Dana, thanks for the call.';
  assert.equal(isDraftApproved({ status: 'approved', approvedHash: draftHash(text), text }), true);
  assert.equal(isDraftApproved({ status: 'approved', approvedHash: draftHash(text), text: 'Hi Dana, thanks!' }), false);
  assert.equal(isDraftApproved({ status: 'draft', approvedHash: draftHash(text), text }), false);
});

test('the skeleton greets by first name and states nothing about the candidate', () => {
  assert.deepEqual(draftSkeletonParams({ contactName: '  Dana   Levi ', purpose: 'recruiter', jobTitle: 'QA Lead', companyName: 'Acme' }), { name: 'Dana', role: 'QA Lead', company: 'Acme' });
  assert.deepEqual(draftSkeletonParams({ contactName: 'Dana', purpose: 'thank_you', jobTitle: null, companyName: null }), { name: 'Dana', role: '', company: '' });
});

test('drafts and days', () => {
  assert.equal(DraftFieldsSchema.safeParse({ purpose: 'recruiter', text: '' }).success, false);
  assert.equal(linkAddress('ftp://x'), null);
  assert.equal(parseDay('2026-10-22')?.toISOString(), '2026-10-22T00:00:00.000Z');
  assert.equal(parseDay('2026-13-01'), null);
});
