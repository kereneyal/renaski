import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'hono/jsx';
import type { PackRow } from '../../pack/store';
import { ApplicationPackCard, type ApplicationPackProps } from './application-pack-card';

(globalThis as unknown as { React: typeof React }).React = React;

const at = new Date('2026-12-24T06:00:00Z');

/** Synthetic: a pack the recommended floor stopped, shaped like a stored product-lead posting's. */
const stopped = (over: Partial<PackRow> = {}): PackRow =>
  ({
    id: 1, jobId: 42, status: 'stopped', trigger: 'manual', ceilingWaived: false, step: null,
    stop: 'low-ceiling', why: 'Editing can take this resume to 70 at most. A pack is recommended from 75',
    resumeId: 1, resumeName: 'Resume', matchId: 10, tailoredMatchId: null, verificationId: null, coverLetterId: null,
    baseText: null, text: null, edits: {}, scoreBefore: 48, scoreAfter: null, document: null, fileName: null,
    sentAt: null, notifiedAt: null, queuedAt: at, startedAt: at, finishedAt: at, ...over,
  }) as PackRow;

const props = (over: Partial<ApplicationPackProps> = {}): ApplicationPackProps => ({
  jobId: 42, url: 'https://example.com/jobs/1', pack: stopped(), kept: false, applied: false, resumeLabel: 'Resume v2',
  files: { docx: false, pdf: false }, edits: { applied: 0, done: [], unplaced: [], held: [], checks: [] }, changes: [],
  company: null, asks: [], unbacked: [], letter: false, automatic: false, sameRoleJobId: null, cost: '', ...over,
});

const html = async (p: ApplicationPackProps) => (await ApplicationPackCard(p))!.toString();

test('under the recommended score the decision is offered, in neutral words, with the resume version', async () => {
  const out = await html(props());
  assert.match(out, /Under the recommended score for a pack/);
  assert.match(out, /Prepare it anyway/);
  assert.match(out, /name="anyway" value="1"/);
  assert.match(out, /Try again/);
  assert.match(out, /from Resume v2/);
  assert.doesNotMatch(out, /worth/i);
});

test('a job already applied to keeps Prepare anyway and loses the plain Try again', async () => {
  const out = await html(props({ applied: true }));
  assert.match(out, /Prepare it anyway/);
  assert.doesNotMatch(out, /Try again/);
});

test('a stop other than the floor offers no override', async () => {
  const out = await html(props({ pack: stopped({ stop: 'failed-gate', why: 'Work authorization' }) }));
  assert.doesNotMatch(out, /Prepare it anyway/);
  assert.doesNotMatch(out, /name="anyway"/);
});

test('a pack prepared anyway says so, and a sent one offers nothing to redo', async () => {
  const ready = stopped({ status: 'ready', stop: null, why: null, ceilingWaived: true });
  assert.match(await html(props({ pack: ready })), /Prepared at your request below the recommended score of 75/);
  const sent = await html(props({ pack: stopped({ sentAt: at }), applied: true }));
  assert.doesNotMatch(sent, /Prepare it anyway/);
  assert.doesNotMatch(sent, /Try again/);
});
