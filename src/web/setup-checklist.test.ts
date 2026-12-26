import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSetupChecklist, type ChecklistFacts } from './setup-checklist';

const base: ChecklistFacts = {
  setupCompleted: true,
  dismissed: false,
  hasResume: false,
  aiReady: false,
  gmailConnected: false,
  gmailAutoImport: false,
  hasCareerAchievements: false,
  routineSet: false,
  notificationsSet: false,
};

test('returns null before setup completes or when dismissed', () => {
  assert.equal(buildSetupChecklist({ ...base, setupCompleted: false }), null);
  assert.equal(buildSetupChecklist({ ...base, dismissed: true }), null);
});

test('returns the first incomplete item as next and lists all remaining items', () => {
  const view = buildSetupChecklist({ ...base, hasResume: true });
  assert.ok(view);
  assert.equal(view.next.key, 'ai');
  assert.equal(view.items.length, 7);
  assert.equal(view.items[0]?.done, true);
});

test('returns null once all optional items are complete', () => {
  const allDone = buildSetupChecklist({
    setupCompleted: true,
    dismissed: false,
    hasResume: true,
    aiReady: true,
    gmailConnected: true,
    gmailAutoImport: true,
    hasCareerAchievements: true,
    routineSet: true,
    notificationsSet: true,
  });
  assert.equal(allDone, null);
});
