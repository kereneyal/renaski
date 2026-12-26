import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WELCOME_STEPS,
  currentStep,
  isCompletedOnboardingSearch,
  isSkippable,
  needsWelcome,
  nextStep,
  placeSet,
  previousStep,
  setupProgress,
  stepDone,
  stepNumber,
  summarizeScoreRun,
  type WelcomeFacts,
} from './welcome-steps';

const blank: WelcomeFacts = {
  aiReady: false,
  jobCount: 0,
  searchAttempted: false,
  profileReady: false,
  placeSet: false,
  sourcesOn: 0,
  confirmedAchievements: 0,
  routineSet: false,
  skipped: [],
  scoredCount: 0,
  setupCompletedAt: null,
};

test('the wizard walks the 4 steps in order, without requiring AI', () => {
  assert.deepEqual(WELCOME_STEPS, ['profile', 'place', 'sources', 'search']);
  assert.equal(currentStep(blank), 'profile');
  assert.equal(currentStep({ ...blank, profileReady: true }), 'place');
  assert.equal(currentStep({ ...blank, profileReady: true, placeSet: true }), 'sources');
  assert.equal(currentStep({ ...blank, profileReady: true, placeSet: true, searchAttempted: true }), 'search');
  assert.equal(currentStep({ ...blank, profileReady: true, placeSet: true, searchAttempted: true, setupCompletedAt: new Date() }), null);
});

test('isCompletedOnboardingSearch ignores unrelated, cancelled, and completely failed runs', () => {
  assert.equal(isCompletedOnboardingSearch(null), false);
  assert.equal(isCompletedOnboardingSearch({ fetched: 10, sources: 1, sourcesFailed: 0 }), false);
  assert.equal(isCompletedOnboardingSearch({ onboarding: true, aborted: 1, reason: 'cancelled', fetched: 0, sources: 0, sourcesFailed: 0 }), false);
  assert.equal(isCompletedOnboardingSearch({ onboarding: true, fetched: 0, sources: 2, sourcesFailed: 2 }), false);
  assert.equal(isCompletedOnboardingSearch({ onboarding: true, fetched: 0, sources: 1, sourcesFailed: 0 }), true);
  assert.equal(isCompletedOnboardingSearch({ onboarding: true, fetched: 5, sources: 2, sourcesFailed: 1 }), true);
});

test('a zero-result search completes both sources and search steps, while historical jobs alone do not', () => {
  const historicalOnly: WelcomeFacts = {
    ...blank,
    profileReady: true,
    placeSet: true,
    searchAttempted: false,
    jobCount: 50,
  };
  assert.equal(stepDone('sources', historicalOnly), false);
  assert.equal(stepDone('search', historicalOnly), false);

  const afterZeroResults: WelcomeFacts = {
    ...blank,
    profileReady: true,
    placeSet: true,
    searchAttempted: true,
    jobCount: 0,
  };
  assert.equal(stepDone('sources', afterZeroResults), true);
  assert.equal(stepDone('search', afterZeroResults), true);
  assert.equal(currentStep(afterZeroResults), 'search');
  assert.equal(currentStep({ ...afterZeroResults, setupCompletedAt: new Date() }), null);
});

test('steps are numbered from 1 and each leads to the next and back', () => {
  assert.equal(stepNumber('profile'), 1);
  assert.equal(stepNumber('place'), 2);
  assert.equal(stepNumber('sources'), 3);
  assert.equal(stepNumber('search'), 4);
  assert.equal(previousStep('profile'), null);
  assert.equal(nextStep('profile'), 'place');
  assert.equal(previousStep('search'), 'sources');
  assert.equal(nextStep('search'), null);
});

test('the progress line counts the steps done and the minutes the rest take', () => {
  const progress = setupProgress([
    { key: 'profile', done: true },
    { key: 'place', done: false },
    { key: 'sources', done: false },
    { key: 'search', done: false },
  ]);
  assert.deepEqual(progress, { done: 1, total: 4, minutesLeft: 3 });
});

test('needsWelcome follows setupCompletedAt alone', () => {
  assert.equal(needsWelcome({ setupCompletedAt: null }), true);
  assert.equal(needsWelcome({ setupCompletedAt: new Date() }), false);
});

test('the place step is done once the search says where the candidate lives or looks', () => {
  assert.equal(placeSet(null), false);
  assert.equal(placeSet({ residence: null, countries: [], regions: [] }), false);
  assert.equal(placeSet({ residence: 'IL', countries: [], regions: [] }), true);
  assert.equal(placeSet({ residence: null, countries: ['DE'], regions: [] }), true);
  assert.equal(placeSet({ residence: null, countries: [], regions: ['WORLDWIDE'] }), true);
});

test('only place and sources are skippable for good', () => {
  assert.equal(isSkippable('place'), true);
  assert.equal(isSkippable('sources'), true);
  assert.equal(isSkippable('profile'), false);
  assert.equal(isSkippable('search'), false);
  assert.equal(stepDone('place', { ...blank, skipped: ['place'] }), true);
  assert.equal(stepDone('profile', { ...blank, skipped: ['profile'] }), false);
});

test('summarizeScoreRun reads the reclassify stats in plain words', () => {
  const ok = summarizeScoreRun({ reclassified: 100, unchanged: 18, promoted: 0, filterDismissed: 212, remaining: 40 });
  assert.equal(ok.kind, 'ok');
  assert.match(ok.text, /100/);
  assert.match(ok.text, /18/);
  assert.equal(summarizeScoreRun({ aborted: 1, reason: 'blank-profile' }).kind, 'warn');
  assert.equal(summarizeScoreRun({ reclassified: 0, failed: 3 }).kind, 'warn');
});
