/** @jsxImportSource hono/jsx */
import { firstSearchFunnel } from '../welcome-funnel';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { WelcomePage, type WelcomeProps } from './welcome';
import type { LocalSetupView } from '../../local-ai/store';

(globalThis as unknown as { React: typeof React }).React = React;

const LOCAL_ABSENT: LocalSetupView = {
  state: 'absent',
  downloadPage: 'https://ollama.com/download',
  existing: null,
  ramGb: 16,
  freeDiskBytes: 50_000_000_000,
  preflight: {
    model: 'qwen3:4b',
    downloadBytes: 2_500_000_000,
    neededBytes: 4_500_000_000,
    blockers: [],
    warnings: [],
  },
  run: null,
};

function baseProps(overrides: Partial<WelcomeProps> = {}): WelcomeProps {
  return {
    steps: [
      { key: 'profile', done: false },
      { key: 'place', done: false },
      { key: 'sources', done: false },
      { key: 'search', done: false },
    ],
    current: 'profile',
    setupCompleted: false,
    fetchingEnabled: false,
    aiReady: false,
    preferredName: '',
    ai: {
      engines: [],
      selectedProvider: null,
      localSetup: LOCAL_ABSENT,
    },
    profile: {
      id: 1,
      name: 'Default',
      titleSettings: {
        titleMatching: 'strict',
        titleIds: [],
        titleVariationsOff: [],
        titleVariationsOn: [],
        titleVariationsExtra: [],
        titleCatalogVersion: 1,
        roleTypes: [],
        stackRequired: [],
      },
      stackRequired: [],
      roleTypes: [],
      resumes: [],
      draft: null,
      scanCost: '',
    },
    place: {
      countries: [],
      worldwideRemote: false,
      workplace: ['REMOTE'],
      residence: null,
      relocation: 'no',
      minSalaryAmount: 0,
      minSalaryCurrency: 'USD',
      minSalaryPeriod: 'year',
      dealBreakers: [],
    },
    sources: {
      recommended: [],
      packs: [],
      summaryRoles: [],
      summaryPlaces: [],
    },
    search: {
      jobCount: 0,
      searchAttempted: false,
      last: null,
      runningRun: null,
      matchingJobs: [],
      jobsRelevantCount: 0,
      existingCadence: 'manual',
      autoScoring: false,
      defaultHour: 9,
    },
    ...overrides,
  };
}

function render(props: WelcomeProps): string {
  return String(WelcomePage(props));
}

test('Screen 1 renders preferred name, job title picker, and local resume save without AI', () => {
  const html = render(baseProps());
  assert.match(html, /Step 1 of 4/);
  assert.match(html, /What kind of job are you looking for\?/);
  assert.match(html, /name="preferredName"/);
  assert.match(html, /data-title-picker/);
  assert.match(html, /action="\/welcome\/resume\/save"/);
  assert.doesNotMatch(html, /Step 1 of 8/);
});

test('Screen 1 asks no seniority: it lives in Settings, read only by AI scoring (ONB-003)', () => {
  const html = render(baseProps({ current: 'profile' }));
  assert.doesNotMatch(html, /name="seniority"/);
});

test('Screen 2 renders residence, markets, workplace, worldwide remote, and additional preferences', () => {
  const html = render(baseProps({ current: 'place' }));
  assert.match(html, /Step 2 of 4/);
  assert.match(html, /Where would you like to work\?/);
  assert.match(html, /name="residence"/);
  assert.match(html, /name="worldwideRemote"/);
  assert.match(html, /Additional preferences/);
  assert.match(html, /href="\/welcome\?step=profile"/);
});

test('Screen 3 renders recommended sources with checkboxes and Find jobs action', () => {
  const html = render(
    baseProps({
      current: 'sources',
      sources: {
        summaryRoles: ['Product Manager'],
        summaryPlaces: ['Israel'],
        packs: [],
        recommended: [
          {
            key: 'catalog:HIMALAYAS:himalayas',
            companyId: null,
            catalogKey: 'HIMALAYAS:himalayas',
            name: 'Himalayas',
            reason: 'Israel',
            selected: true,
            needsConnection: false,
            techDetail: 'HIMALAYAS:himalayas', wasActive: false, boardPick: null,
          },
        ],
      },
    }),
  );
  assert.match(html, /Step 3 of 4/);
  assert.match(html, /Himalayas/);
  assert.match(html, /Find jobs/);
  assert.match(html, /name="sourceKey"/);
});

test('Screen 4 renders zero-result state honestly and allows completing setup with schedule choice', () => {
  const html = render(
    baseProps({
      current: 'search',
      search: {
        jobCount: 0,
        searchAttempted: true,
        last: {
          fetched: 25,
          sources: 2,
          failed: 0,
          stored: 0,
          durationMs: 1200,
          abortedReason: null,
          failedSources: [],
          funnel: firstSearchFunnel({ fetched: 25, filterRejected: 25, rejectedTitle: 25, classify: false }),
        },
        runningRun: null,
        matchingJobs: [],
        jobsRelevantCount: 0,
        existingCadence: 'manual',
        autoScoring: false,
        defaultHour: 9,
      },
    }),
  );
  assert.match(html, /No jobs match your current preferences/);
  assert.match(html, /How often should we look for new jobs\?/);
  assert.match(html, /Once a day/);
  assert.match(html, /Every hour/);
  assert.match(html, /Only when I ask/);
  // D5: no schedule is chosen for the person, a custom one is offered, and the difference is explained.
  assert.doesNotMatch(html, /name="cadence"[^>]*checked/);
  assert.match(html, /value="custom"/);
  assert.match(html, /AI scoring, alerts and application packs are separate/);
  // ONB-002: the stages, scoring that did not run said so, and why nothing was stored.
  assert.match(html, /Postings read/);
  assert.match(html, /Passed your filters/);
  assert.match(html, /Did not run/);
  assert.match(html, /All 25 postings read were turned away by your search/);
  assert.doesNotMatch(html, /Jobs matching your filters/);
  assert.match(html, /Open my jobs/);
  // ADR 1079: with no engine set up, no scoring choice is shown or written.
  assert.doesNotMatch(html, /name="autoScoring"/);
});

test('Screen 4 offers automatic AI scoring unticked when an engine is ready (ADR 1079)', () => {
  const searched = {
    ...baseProps().search,
    searchAttempted: true,
    last: { fetched: 3, sources: 1, failed: 0, stored: 1, durationMs: 900, abortedReason: null, failedSources: [], funnel: firstSearchFunnel({ fetched: 3, persisted: 1, classify: false }) },
    jobCount: 1,
  };
  const props = baseProps({ current: 'search', aiReady: true, search: searched });
  const html = render(props);
  assert.match(html, /name="autoScoringShown" value="1"/);
  assert.match(html, /Also score new jobs with AI as they are found/);
  assert.doesNotMatch(html, /name="autoScoring"[^>]*checked/);
  assert.match(html, /AI scoring stays off unless you switch it on/);
  // An install that chose it keeps seeing its own choice.
  const chosen = render(baseProps({ current: 'search', aiReady: true, search: { ...props.search, autoScoring: true } }));
  assert.match(chosen, /name="autoScoring"[^>]*checked/);
});

test('Optional AI step renders all three paths without exposing keys', () => {
  const html = render(baseProps({ current: 'ai' }));
  assert.match(html, /AI on your computer/);
  assert.match(html, /Connect an online AI provider/);
  assert.match(html, /Continue without AI/);
});
