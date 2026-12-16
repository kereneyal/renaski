/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import type { FitBreakdown } from '../../fit/weighted';
import { displayedFitCap, FitBreakdownRow } from './job-detail';

(globalThis as unknown as { React: typeof React }).React = React;

const legacy = { weightsVersion: '30-20-15-15-10-10', dimensions: [], score: 100, evidenced: 1, modelFit: 50, cap: null } satisfies FitBreakdown;

test('legacy no-profile-stack breakdown explains its stored final score without rescoring', async () => {
  assert.deepEqual(displayedFitCap(legacy, 50, ['no-profile-stack']), { uncapped: 100, final: 50, cap: 'no-profile-stack' });
  const html = await (<FitBreakdownRow breakdown={legacy} finalScore={50} flags={['no-profile-stack']} claims={new Map()} />).toString();
  assert.match(html, /100/);
  assert.match(html, /50/);
});

test('an unrelated lower final score does not invent a profile cap', () => {
  assert.deepEqual(displayedFitCap(legacy, 50, []), { uncapped: 100, final: 100, cap: null });
});
