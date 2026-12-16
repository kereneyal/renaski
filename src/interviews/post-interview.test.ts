import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedLines, postInterviewActionCenter } from './post-interview';

test('action center fails closed without a linked SpeakApp recording', () => {
  assert.deepEqual(
    postInterviewActionCenter({ linkedToSpeakApp: false, jobTitle: 'PM', companyName: 'Acme', interviewers: 'Dana', questionsAsked: 'Why us?', feedback: 'Use a clearer metric', followUps: 'Send portfolio' }),
    { ready: false, thankYouDraft: '', improvementPoints: [], hasFollowUps: false },
  );
});

test('action center fails closed when a link has no approved debrief', () => {
  assert.equal(postInterviewActionCenter({ linkedToSpeakApp: true, jobTitle: 'PM', companyName: null, interviewers: null, questionsAsked: null, feedback: null, followUps: null }).ready, false);
});

test('action center uses existing metadata and verbatim approved notes only', () => {
  const view = postInterviewActionCenter({
    linkedToSpeakApp: true,
    jobTitle: 'Staff Product Manager',
    companyName: 'Acme',
    interviewers: 'Dana',
    questionsAsked: '[SpeakApp abc123 · 2026-10-28]\n- How do you measure growth?',
    feedback: '- Lead with the result\n- Add the revenue metric',
    followUps: '1. Send the case study',
  });
  assert.equal(view.ready, true);
  assert.match(view.thankYouDraft, /Dana/);
  assert.match(view.thankYouDraft, /Staff Product Manager role at Acme/);
  assert.match(view.thankYouDraft, /How do you measure growth\?/);
  assert.deepEqual(view.improvementPoints, ['Lead with the result', 'Add the revenue metric', 'How do you measure growth?']);
  assert.equal(view.hasFollowUps, true);
});

test('approved lines remove source headers, markers and duplicates', () => {
  assert.deepEqual(approvedLines('[SpeakApp ref · date]\n• One\n- one\n2) Two'), ['One', 'Two']);
});
