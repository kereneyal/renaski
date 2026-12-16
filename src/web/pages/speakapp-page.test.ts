import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { SpeakAppPage, type SpeakAppPageProps } from './speakapp';
import type { SpeakAppDebrief } from '../../speakapp/debrief';

// The page is rendered directly here, not through the app (gotcha 2). Invented text only.
(globalThis as unknown as { React: typeof React }).React = React;

const DEBRIEF: SpeakAppDebrief & { roundId: number } = {
  roundId: 2, model: 'm', overview: '- o', questionsAsked: '', feedback: '', followUps: '- next', terms: '', factSuggestions: [],
};

function props(over: Partial<SpeakAppPageProps>): SpeakAppPageProps {
  return {
    connection: { connected: true, connectedAt: new Date('2026-11-01T00:00:00Z') },
    items: [],
    hasMore: false,
    review: { recording: { id: 'rec-1', title: 'Call', date: null, duration: null, language: null, status: 'done' }, transcript: 'Speaker 1: hi', complete: true, readAt: new Date('2026-11-01T00:00:00Z') },
    debrief: null,
    rounds: [{ id: 2, name: 'Round 2', jobTitle: 'Role' }],
    refreshedAt: null,
    refreshStale: false,
    pending: 0,
    ...over,
  };
}
const render = async (p: SpeakAppPageProps): Promise<string> => (await SpeakAppPage(p))?.toString() ?? '';
const status = (html: string, row: 'Summary draft' | 'Interview intelligence'): string | undefined =>
  html.match(new RegExp(`<span>${row}</span><[^>]*>([^<]*)<`))?.[1];

test('before any draft: the summary draft is not generated, the intelligence is not generated, and no intelligence button is offered', async () => {
  const html = await render(props({}));
  assert.equal(status(html, 'Summary draft'), 'Not generated');
  assert.equal(status(html, 'Interview intelligence'), 'Not generated');
  assert.doesNotMatch(html, /debrief\/intelligence/);
  assert.match(html, /Create the summary draft first/);
});

test('a failed summary draft reads Failed, and the missing intelligence stays Not generated', async () => {
  const html = await render(props({ coreFailure: { roundId: 2, reason: 'cut-off' } }));
  assert.equal(status(html, 'Summary draft'), 'Failed');
  assert.equal(status(html, 'Interview intelligence'), 'Not generated');
});

test('a ready summary draft offers the intelligence as its own form, separate from Save', async () => {
  const html = await render(props({ debrief: DEBRIEF }));
  assert.equal(status(html, 'Summary draft'), 'Ready');
  assert.equal(status(html, 'Interview intelligence'), 'Not generated');
  assert.match(html, /action="\/interviews\/speakapp\/debrief\/intelligence"/);
  assert.match(html, /Generate interview intelligence/);
  assert.match(html, /only when you press the button/);
  // The button's form is not inside the Save form.
  const save = html.slice(html.indexOf('/debrief/save'), html.indexOf('</form>', html.indexOf('/debrief/save')));
  assert.doesNotMatch(save, /debrief\/intelligence/);
});

test('a failed intelligence reads Failed with a retry, and the summary draft stays Ready', async () => {
  const html = await render(props({ debrief: DEBRIEF, intelligence: { roundId: 2, status: 'failed', reason: 'cut-off' } }));
  assert.equal(status(html, 'Summary draft'), 'Ready');
  assert.equal(status(html, 'Interview intelligence'), 'Failed');
  assert.match(html, /Try again/);
  assert.match(html, /debrief\/intelligence/);
});

test('a ready intelligence shows its brief and no button to spend again', async () => {
  const html = await render(props({
    debrief: DEBRIEF,
    intelligence: { roundId: 2, status: 'ready', model: 'claude-x', intelligence: { topInsights: [{ text: 'An insight', label: 'fact', quote: 'a quote' }], recruiterSignals: [], performance: { strengths: [], weakExplanations: [], unsupportedClaims: [], missedOpportunities: [] }, hiringRisks: [], nextRoundPrep: { recommendations: [], likelyQuestions: [], recommendedStories: [], specificImprovements: [] } } },
  }));
  assert.equal(status(html, 'Interview intelligence'), 'Ready');
  assert.match(html, /An insight/);
  assert.doesNotMatch(html, /debrief\/intelligence/);
});

test('an intelligence for another round is not shown for this draft', async () => {
  const html = await render(props({ debrief: DEBRIEF, intelligence: { roundId: 9, status: 'ready', model: 'm', intelligence: null } }));
  assert.match(html, /debrief\/intelligence/);
});
