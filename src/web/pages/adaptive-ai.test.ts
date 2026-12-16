import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { DEFAULT_ADAPTIVE_SETTINGS } from '../../adaptive-ai/activation';
import { AdaptiveAiForm, AdaptiveCheckPage } from './adaptive-ai';

(globalThis as unknown as { React: typeof React }).React = React;

// ADR 1060 phase 2: the AI tab's form says what is in force, and the check page downloads nothing.

test('adaptive form: off by default, every consent unticked, both actions are POSTs', async () => {
  const html = String(await AdaptiveAiForm({ settings: DEFAULT_ADAPTIVE_SETTINGS }));
  assert.match(html, /method="post" action="\/settings\/ai\/adaptive"/);
  assert.match(html, /formaction="\/settings\/ai\/adaptive\/check"/);
  for (const name of ['enabled', 'consentCloud', 'consentPaid', 'consentDownloads']) {
    assert.doesNotMatch(html, new RegExp(`name="${name}"[^>]*checked`), name);
  }
  assert.match(html, /value="free-first"[^>]*checked/);
});

test('adaptive form: balanced without consent says local only is in force', async () => {
  const html = String(await AdaptiveAiForm({ settings: { ...DEFAULT_ADAPTIVE_SETTINGS, enabled: true, mode: 'balanced' } }));
  assert.match(html, /In force now: Local only/);
});

test('adaptive check page: models are data, and it offers no download', async () => {
  const html = String(await AdaptiveCheckPage({
    machine: 'darwin/arm64 · Apple M4 Pro (14) · 24 GB',
    tier: 'mid',
    budgetGb: 15.6,
    engines: ['Ollama: qwen3:8b'],
    recommendations: [
      { task: 'scoring', language: 'he', model: 'qwen3:14b', installed: false, downloadGb: 9.3, score: 0.8, windowTokens: 16_384 },
      { task: 'verify', language: 'en', model: null, installed: false, downloadGb: null, score: null, windowTokens: 16_384 },
    ],
  }));
  assert.match(html, /<span translate="no">qwen3:14b<\/span>/);
  assert.match(html, /not installed, 9\.3 GB/);
  assert.doesNotMatch(html, /ollama pull|action="[^"]*pull/i);
});
