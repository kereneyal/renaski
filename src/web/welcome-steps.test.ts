import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP_MINUTES,
  WELCOME_STEPS,
  currentStep,
  isSkippable,
  isWelcomeStep,
  needsWelcome,
  placeSet,
  careerDone,
  CAREER_GOAL,
  nextStep,
  previousStep,
  setupProgress,
  stepDone,
  stepNumber,
  summarizeScoreRun,
  type WelcomeFacts,
} from './welcome-steps';

const fresh: WelcomeFacts = {
  aiReady: false,
  jobCount: 0,
  profileReady: false,
  placeSet: false,
  confirmedAchievements: 0,
  achievementsWaiting: 0,
  skipped: [],
  routineSet: false,
  scoredCount: 0,
  sourcesWaiting: 0,
  setupCompletedAt: null,
};

test('the wizard walks the steps in order, each derived from data', () => {
  assert.equal(currentStep(fresh), 'ai');
  assert.equal(currentStep({ ...fresh, aiReady: true }), 'profile', 'who you are comes before the test search');
  assert.equal(currentStep({ ...fresh, aiReady: true, profileReady: true }), 'place', 'where you look comes before the test search');
  assert.equal(currentStep({ ...fresh, aiReady: true, profileReady: true, placeSet: true }), 'career');
  const ready = { aiReady: true, profileReady: true, placeSet: true, confirmedAchievements: 3 };
  assert.equal(currentStep({ ...fresh, ...ready }), 'search');
  assert.equal(currentStep({ ...fresh, ...ready, jobCount: 312 }), 'matches');
  assert.equal(
    currentStep({ ...fresh, ...ready, jobCount: 312, sourcesWaiting: 3 }),
    'sources',
    'the boards for the search\'s countries come before the first matches',
  );
  assert.equal(
    currentStep({ ...fresh, ...ready, jobCount: 312, sourcesWaiting: 3, scoredCount: 18 }),
    'routine',
    'the routine comes last, once there are matches to be told about',
  );
  assert.equal(
    currentStep({ ...fresh, ...ready, jobCount: 312, sourcesWaiting: 3, scoredCount: 18, routineSet: true }),
    null,
    'a user who skipped the sources step and scored matches is not nagged',
  );
  assert.equal(
    currentStep({ ...fresh, ...ready, jobCount: 312, scoredCount: 18, routineSet: true }),
    null,
    'a returning user has nothing left to do',
  );
});

test('steps are numbered from 1 and each leads to the next and back', () => {
  assert.deepEqual(WELCOME_STEPS.map(stepNumber), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(nextStep('ai'), 'profile');
  assert.equal(nextStep('profile'), 'place');
  assert.equal(nextStep('place'), 'career');
  assert.equal(nextStep('career'), 'search');
  assert.equal(nextStep('matches'), 'routine');
  assert.equal(nextStep('routine'), null);
  assert.equal(previousStep('ai'), null);
  assert.equal(previousStep('search'), 'career');
});

test('the progress line counts the steps done and the minutes the rest take', () => {
  const all = WELCOME_STEPS.map((key) => ({ key, done: false }));
  const total = WELCOME_STEPS.reduce((sum, s) => sum + STEP_MINUTES[s], 0);
  assert.deepEqual(setupProgress(all), { done: 0, total: 8, minutesLeft: total });
  const two = all.map((s) => ({ ...s, done: s.key === 'ai' || s.key === 'profile' }));
  assert.deepEqual(setupProgress(two), {
    done: 2,
    total: 8,
    minutesLeft: total - STEP_MINUTES.ai - STEP_MINUTES.profile,
  });
  assert.deepEqual(setupProgress(all.map((s) => ({ ...s, done: true }))), { done: 8, total: 8, minutesLeft: 0 });
});

test('a later step can be done before an earlier one — completion is per step', () => {
  const f = { ...fresh, profileReady: true, scoredCount: 3 };
  assert.equal(stepDone('profile', f), true);
  assert.equal(stepDone('matches', f), true);
  assert.equal(currentStep(f), 'ai', 'the first undone step still leads');
});

test('needsWelcome follows the flag alone, not the steps', () => {
  assert.equal(needsWelcome(fresh), true);
  assert.equal(needsWelcome({ setupCompletedAt: new Date() }), false);
  assert.equal(isWelcomeStep('profile'), true);
  assert.equal(isWelcomeStep('nope'), false);
});

test('summarizeScoreRun reads the reclassify stats in plain words', () => {
  const ok = summarizeScoreRun({ reclassified: 100, unchanged: 18, promoted: 0, filterDismissed: 212, remaining: 40 });
  assert.equal(ok.kind, 'ok');
  assert.equal(
    ok.text,
    'Scored 100 jobs — 18 look like a match; 212 set aside as off-topic without AI; 40 more waiting for the next pass.',
  );
  // N2: the pass says why the rest were set aside, the base filter's gate and the winning search's reason.
  assert.equal(
    summarizeScoreRun({
      reclassified: 10,
      unchanged: 2,
      dismissedLowFit: 6,
      dismissedLocation: 2,
      filterDismissed: 35,
      rejectedTitle: 30,
      rejectedPlace: 5,
    }).text,
    'Scored 10 jobs — 2 look like a match (not a match: 6 under the fit threshold, 2 with a location mismatch); 35 set aside as off-topic without AI — 30 without a title keyword, 5 outside your places.',
  );
  // #539: one gate that took them all is named once, not with the same number twice.
  assert.equal(
    summarizeScoreRun({ reclassified: 0, filterDismissed: 406, rejectedTitle: 406 }).text,
    'Scored 0 jobs — 0 look like a match; 406 set aside as off-topic without AI — all without a title keyword.',
  );
  assert.equal(summarizeScoreRun({ aborted: 1, reason: 'blank-profile' }).kind, 'warn');
  assert.equal(summarizeScoreRun({ reclassified: 0, failed: 3 }).kind, 'warn');
  assert.equal(
    summarizeScoreRun({ reclassified: 0, failed: 10, lastError: 'no API key — paste one on /settings, or set it in .env' }).text,
    'Scored 0 jobs — 0 look like a match; 10 could not be scored — the AI did not answer: no API key — paste one on /settings, or set it in .env.',
  );
});

test('the place step is done once the search says where the candidate lives or looks', () => {
  assert.equal(placeSet(null), false);
  assert.equal(placeSet({ residence: null, countries: [], regions: [] }), false, 'a fresh search: anywhere');
  assert.equal(placeSet({ residence: 'IL', countries: [], regions: [] }), true);
  assert.equal(placeSet({ residence: null, countries: ['DE'], regions: [] }), true);
  assert.equal(placeSet({ residence: null, countries: [], regions: ['EUROPE'] }), true);
});

test('the career step is done at the goal, or with one once nothing achieved is left to confirm', () => {
  assert.equal(careerDone({ confirmedAchievements: 0, achievementsWaiting: 0 }), false, 'nothing imported');
  assert.equal(careerDone({ confirmedAchievements: CAREER_GOAL - 1, achievementsWaiting: 4 }), false);
  assert.equal(careerDone({ confirmedAchievements: CAREER_GOAL, achievementsWaiting: 4 }), true);
  assert.equal(careerDone({ confirmedAchievements: 1, achievementsWaiting: 0 }), true, 'a short document');
});

test('a skipped step counts as done only when it may be skipped for good', () => {
  const at = { ...fresh, aiReady: true, profileReady: true };
  assert.equal(currentStep({ ...at, skipped: ['place'] }), 'career');
  assert.equal(currentStep({ ...at, skipped: ['place', 'career'] }), 'search');
  assert.equal(currentStep({ ...fresh, skipped: ['ai'] }), 'ai', 'connecting an AI cannot be skipped away');
  assert.equal(isSkippable('career'), true);
  assert.equal(isSkippable('matches'), false);
});

test('the routine may be skipped for good: the default schedule then stands', () => {
  const done = { aiReady: true, profileReady: true, placeSet: true, confirmedAchievements: 3, jobCount: 9, scoredCount: 4 };
  assert.equal(currentStep({ ...fresh, ...done }), 'routine');
  assert.equal(currentStep({ ...fresh, ...done, skipped: ['routine'] }), null);
});
