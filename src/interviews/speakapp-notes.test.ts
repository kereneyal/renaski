import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendInterviewNote, MAX_INTERVIEW_NOTE } from './model';

test('reviewed SpeakApp notes append with a source without replacing prior notes', () => {
  assert.equal(appendInterviewNote('Earlier note', 'SpeakApp abc123 · 2026-10-27', '  Asked about scale.  '), 'Earlier note\n\n[SpeakApp abc123 · 2026-10-27]\nAsked about scale.');
});

test('blank reviewed notes change nothing and oversized combined notes are refused', () => {
  assert.equal(appendInterviewNote('Keep me', 'SpeakApp abc123', '  '), 'Keep me');
  assert.throws(() => appendInterviewNote('x'.repeat(MAX_INTERVIEW_NOTE), 'SpeakApp abc123', 'one more'), /local limit/);
});
