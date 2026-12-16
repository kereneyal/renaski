import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followUpLines, missingFollowUpTitles, pickFollowUpLines, MAX_FOLLOW_UP_LINE, MAX_FOLLOW_UP_LINES } from './follow-up-lines';

test('splits a note into one candidate line per non-empty line', () => {
  assert.deepEqual(followUpLines('Send the portfolio.\nEmail the references.'), ['Send the portfolio.', 'Email the references.']);
});

test('strips bullet, numbered and lettered list markers', () => {
  assert.deepEqual(
    followUpLines('- Send examples\n* Share a writeup\n• Book a slot\n1. Reply to recruiter\n2) Confirm salary\na) Thank the panel'),
    ['Send examples', 'Share a writeup', 'Book a slot', 'Reply to recruiter', 'Confirm salary', 'Thank the panel'],
  );
});

test('drops source-header lines and blank lines', () => {
  assert.deepEqual(followUpLines('[SpeakApp abc123 · 2026-10-27]\nSend examples\n\n   \nBook a slot'), ['Send examples', 'Book a slot']);
});

test('removes duplicates case- and whitespace-insensitively, keeping the first', () => {
  assert.deepEqual(followUpLines('Send examples\nsend   examples\n- Send examples'), ['Send examples']);
});

test('null, empty, and header-only notes give no lines', () => {
  assert.deepEqual(followUpLines(null), []);
  assert.deepEqual(followUpLines(''), []);
  assert.deepEqual(followUpLines('[SpeakApp abc123]\n\n   '), []);
});

test('a very long line is capped to the title length', () => {
  const [line] = followUpLines(`- ${'x'.repeat(400)}`);
  assert.equal(line?.length, MAX_FOLLOW_UP_LINE);
});

test('the candidate list is capped in count', () => {
  const note = Array.from({ length: MAX_FOLLOW_UP_LINES + 10 }, (_, i) => `Task number ${i}`).join('\n');
  assert.equal(followUpLines(note).length, MAX_FOLLOW_UP_LINES);
});

test('RTL and non-ASCII lines survive intact', () => {
  assert.deepEqual(followUpLines('- לשלוח קורות חיים מעודכנים\n• להודות למראיינת'), ['לשלוח קורות חיים מעודכנים', 'להודות למראיינת']);
});

test('pickFollowUpLines keeps only genuine lines, in the note order, never an invented one', () => {
  const note = 'Send examples\nBook a slot\nEmail references';
  assert.deepEqual(pickFollowUpLines(note, ['Email references', 'Send examples', 'Fabricated task']), ['Send examples', 'Email references']);
  assert.deepEqual(pickFollowUpLines(note, []), []);
  assert.deepEqual(pickFollowUpLines(null, ['Send examples']), []);
});

test('missingFollowUpTitles makes retries idempotent', () => {
  assert.deepEqual(missingFollowUpTitles(['Send note', 'Share case study'], ['Send note']), ['Share case study']);
  assert.deepEqual(missingFollowUpTitles(['Send note'], ['Send note']), []);
});
