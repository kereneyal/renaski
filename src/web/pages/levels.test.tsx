/** @jsxImportSource hono/jsx */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'hono/jsx';
import { LevelsPage } from './levels';

(globalThis as unknown as { React: typeof React }).React = React;

test('without a key the page offers a password field and no pull', async () => {
  const html = await LevelsPage({ connection: { hasKey: false, savedAt: null }, result: null }).toString();
  assert.match(html, /action="\/settings\/levels\/key"/);
  assert.match(html, /type="password"/);
  assert.match(html, /<button[^>]*disabled/);
  assert.doesNotMatch(html, /action="\/settings\/levels\/forget"/);
});

test('with a key the page never shows it, and draws the rows escaped', async () => {
  const html = await LevelsPage({
    connection: { hasKey: true, savedAt: new Date('2026-11-01T08:00:00Z') },
    result: {
      query: { jobFamilySlug: 'software-engineer', locationSlugs: ['israel'], salaryType: 'base_salary', timeRange: '0-12' },
      rows: [{ level: '<b>L5</b>', order: 5, sampleSize: 12, p25: 100000, p50: 120000, p75: undefined, p90: 180000 }],
      readAt: new Date('2026-11-01T08:01:00Z'),
    },
  }).toString();
  assert.match(html, /action="\/settings\/levels\/forget"/);
  assert.doesNotMatch(html, /name="apiKey"/);
  assert.doesNotMatch(html, /<b>L5<\/b>/);
  assert.match(html, /&lt;b&gt;L5/);
  assert.match(html, /120,000/);
});
