/** @jsxImportSource hono/jsx */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'hono/jsx';
import { SpeakAppConnectionPage, SpeakAppPage, type InboxItemView } from './speakapp';

(globalThis as unknown as { React: typeof React }).React = React;

const rec = (over: Partial<InboxItemView['recording']> & { id: string }): InboxItemView['recording'] => ({
  title: 'Recruiter call', date: '2026-10-27', duration: 95, language: 'en', status: 'done', ...over,
});

test('SpeakApp inbox is explicit, escaped, suggests a round, and exposes no credential controls', async () => {
  const recording = rec({ id: 'private-id' });
  const page = SpeakAppPage({
    connection: { connected: true, connectedAt: new Date('2026-10-27T06:00:00.000Z') },
    items: [
      { recording, state: 'reviewed', confirmedRoundId: null, suggestion: { roundId: 7, confidence: 'high', reasons: ['companyMatch', 'sameDay'], score: 7 } },
      { recording: rec({ id: 'other', title: 'Old chat' }), state: 'dismissed', confirmedRoundId: null, suggestion: null },
    ],
    hasMore: false,
    review: { recording, transcript: '<script>not executable</script>', complete: true, readAt: new Date('2026-10-27T06:01:00.000Z') },
    debrief: {
      roundId: 7,
      overview: 'Discussed roadmap.',
      questionsAsked: 'How do you prioritise?',
      feedback: '',
      followUps: 'Send examples.',
      factSuggestions: [{ type: 'achievement', text: 'Led a payment migration', quote: 'I led the payment migration.' }],
      model: 'test-model',
    },
    rounds: [{ id: 7, name: 'Hiring manager', jobTitle: 'Product Lead · Acme' }],
    refreshedAt: new Date('2026-10-27T06:00:00.000Z'),
    refreshStale: false,
    pending: 0,
  });
  const html = await page.toString();

  assert.match(html, /action="\/interviews\/speakapp\/review"/);
  assert.match(html, /action="\/interviews\/speakapp\/inbox\/dismiss"/);
  assert.match(html, /action="\/interviews\/speakapp\/inbox\/restore"/); // the dismissed item is restorable
  assert.match(html, /action="\/interviews\/speakapp\/recordings"/); // Refresh now
  assert.match(html, /&lt;script&gt;not executable&lt;\/script&gt;/);
  assert.match(html, /action="\/interviews\/speakapp\/link"/);
  assert.match(html, /action="\/interviews\/speakapp\/debrief\/save"/);
  assert.match(html, /name="fact" value="0"/);
  assert.match(html, /I led the payment migration\./);
  assert.match(html, /Hiring manager/);
  // the suggested round is pre-selected in the link/debrief round pickers
  assert.match(html, /<option value="7" selected/);
  assert.doesNotMatch(html, /<script>not executable<\/script>|access_token|refresh_token|client_secret/i);
});

test('a disconnected inbox points at the connection and renders no recording', async () => {
  const page = SpeakAppPage({
    connection: { connected: false, connectedAt: null },
    items: [{ recording: rec({ id: 'stale', title: 'Must not render' }), state: 'new', confirmedRoundId: null, suggestion: null }],
    hasMore: false,
    review: null,
    debrief: null,
    rounds: [],
    refreshedAt: null,
    refreshStale: true,
    pending: 0,
  });
  const html = await page.toString();

  assert.match(html, /href="\/settings\/speakapp"/);
  assert.doesNotMatch(html, /action="\/settings\/speakapp\/connect"/); // connecting belongs to Settings
  assert.doesNotMatch(html, /Must not render/);
});

test('an inbox holding pending references but no list says so, and offers Refresh rather than reading by itself', async () => {
  const html = await SpeakAppPage({
    connection: { connected: true, connectedAt: new Date('2026-10-27T06:00:00.000Z') },
    items: [],
    hasMore: false,
    review: null,
    debrief: null,
    rounds: [],
    refreshedAt: null,
    refreshStale: true,
    pending: 2,
  }).toString();

  assert.match(html, /2 recordings are waiting/);
  assert.match(html, /action="\/interviews\/speakapp\/recordings"/);
});

test('the connection page holds the OAuth actions and no review', async () => {
  const off = await SpeakAppConnectionPage({ connection: { connected: false, connectedAt: null } }).toString();
  assert.match(off, /action="\/settings\/speakapp\/connect"/);
  assert.doesNotMatch(off, /\/recordings"|\/review"/);

  const on = await SpeakAppConnectionPage({ connection: { connected: true, connectedAt: new Date('2026-10-27T06:00:00.000Z') } }).toString();
  assert.match(on, /action="\/settings\/speakapp\/disconnect"/);
  assert.match(on, /href="\/interviews\/speakapp"/);
  assert.doesNotMatch(on, /\/recordings"|\/review"/);
});

test('Interview Intelligence Brief renders recruiter signals, performance breakdown, hiring risks, prep recommendations, and fact enrichment badges', async () => {
  const recording = rec({ id: 'intel-rec' });
  const html = await SpeakAppPage({
    connection: { connected: true, connectedAt: new Date('2026-10-27T06:00:00.000Z') },
    items: [{ recording, state: 'reviewed', confirmedRoundId: null, suggestion: { roundId: 9, confidence: 'high', reasons: ['sameDay'], score: 9 } }],
    hasMore: false,
    review: { recording, transcript: 'Interviewer: Tell me about your distributed systems work. Candidate: I scaled Kafka to 50k events/s.', complete: true, readAt: new Date('2026-10-27T06:01:00.000Z') },
    debrief: {
      roundId: 9,
      overview: 'Discussion on architecture and scale.',
      questionsAsked: 'Tell me about your distributed systems work.',
      feedback: 'Strong technical grounding.',
      followUps: 'Follow up on system design loop.',
      factSuggestions: [
        {
          type: 'achievement',
          text: 'Scaled Kafka clusters to 50k events per second',
          quote: 'I scaled Kafka to 50k events/s.',
          isEnrichment: true,
          existingMatchText: 'Maintained event streaming pipelines',
        },
        {
          type: 'skill',
          text: 'Designed schema registry validation rules',
          quote: 'I scaled Kafka to 50k events/s.',
          isEnrichment: false,
        },
        {
          type: 'achievement',
          text: 'Established core event streaming pipeline',
          quote: 'I scaled Kafka to 50k events/s.',
          isDuplicate: true,
          existingMatchText: 'Maintained event streaming pipelines',
        },
      ],
      intelligence: {
        topInsights: [
          {
            text: 'Deep expertise in high-volume streaming architecture',
            label: 'fact',
            quote: 'I scaled Kafka to 50k events/s.',
          },
          {
            text: 'Rehearse database rollback scenarios prior to panel interview',
            label: 'recommendation',
          },
        ],
        recruiterSignals: [
          {
            topic: 'System Scalability',
            evaluationFocus: 'Assessing high-throughput streaming capabilities',
            label: 'fact',
            quote: 'Tell me about your distributed systems work.',
          },
        ],
        performance: {
          strengths: [
            {
              text: 'Clear quantifiable metric on streaming throughput',
              label: 'fact',
              quote: 'I scaled Kafka to 50k events/s.',
            },
          ],
          weakExplanations: [
            {
              text: 'Did not elaborate on consumer backpressure',
              label: 'inference',
            },
          ],
          unsupportedClaims: [],
          missedOpportunities: [
            {
              text: 'Could have mentioned cross-datacenter replication',
              label: 'hypothesis',
            },
          ],
        },
        hiringRisks: [
          {
            category: 'experience_relevance',
            concern: 'Experience centered on streaming rather than relational OLTP',
            label: 'inference',
          },
        ],
        nextRoundPrep: {
          recommendations: [
            {
              text: 'Prepare concrete examples of database transaction boundaries',
              label: 'inference',
            },
          ],
          likelyQuestions: ['How do you handle distributed transaction rollback?'],
          recommendedStories: [
            {
              topic: 'Kafka cluster partition outage recovery',
              why: 'Demonstrates incident response and deep streaming expertise',
              existingEvidenceMatch: 'Led backend event streaming',
            },
          ],
          specificImprovements: ['Highlight exact throughput metrics during system design diagrams'],
        },
      },
      model: 'test-intelligence-model',
    },
    rounds: [{ id: 9, name: 'System Design', jobTitle: 'Principal Architect · Acme' }],
    refreshedAt: new Date('2026-10-27T06:00:00.000Z'),
    refreshStale: false,
    pending: 0,
  }).toString();

  // Header & intelligence brief container
  assert.match(html, /Interview Intelligence Brief/);
  assert.match(html, /Evidence-grounded analysis of recruiter signals/);

  // Recruiter signals
  assert.match(html, /System Scalability/);
  assert.match(html, /Assessing high-throughput streaming capabilities/);
  assert.match(html, /Tell me about your distributed systems work\./);

  // Performance items
  assert.match(html, /Clear quantifiable metric on streaming throughput/);
  assert.match(html, /Did not elaborate on consumer backpressure/);
  assert.match(html, /Could have mentioned cross-datacenter replication/);

  // Hiring risks
  assert.match(html, /Experience centered on streaming rather than relational OLTP/);
  assert.match(html, /Experience relevance/);

  // Next round prep
  assert.match(html, /Prepare concrete examples of database transaction boundaries/);
  assert.match(html, /How do you handle distributed transaction rollback\?/);
  assert.match(html, /Kafka cluster partition outage recovery/);
  assert.match(html, /Led backend event streaming/);
  assert.match(html, /Highlight exact throughput metrics during system design diagrams/);

  // Top actionable takeaways
  assert.match(html, /Top actionable takeaways/);
  assert.match(html, /Deep expertise in high-volume streaming architecture/);
  assert.match(html, /Rehearse database rollback scenarios prior to panel interview/);
  assert.match(html, /Recommendation/);

  // Fact suggestions: enrichment vs new fact vs duplicate badges
  assert.match(html, /Enrichment/);
  assert.match(html, /Enriches existing:/);
  assert.match(html, /Maintained event streaming pipelines/);
  assert.match(html, /New fact/);
  assert.match(html, /Already in Career Master/);

  // Bidirectional isolation
  assert.match(html, /<bdi dir="auto">/);
});
