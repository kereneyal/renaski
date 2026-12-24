import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { withLocale } from '../i18n/locale';
import { preflight } from '../local-ai/setup';
import type { LocalSetupView } from '../local-ai/store';
import type { RunView } from '../local-ai/runs';
import { LocalAiSetup } from './pages/local-ai-card';
import { runLine, runState } from './local-ai-words';

(globalThis as unknown as { React: typeof React }).React = React;

const GB = 1e9;
const weak = { platform: 'win32', arch: 'x64', ramGb: 8, freeDiskBytes: 80 * GB };

function view(over: Partial<LocalSetupView> = {}): LocalSetupView {
  return {
    state: 'noModel',
    existing: null,
    preflight: preflight(weak),
    ramGb: weak.ramGb,
    freeDiskBytes: weak.freeDiskBytes,
    downloadPage: 'https://ollama.com/download/windows',
    run: null,
    ...over,
  };
}

const render = (v: LocalSetupView): string => String(LocalAiSetup({ view: v }));

const RUN: RunView = { model: 'qwen3:4b', phase: 'pulling', step: 'downloading', percent: 40, completed: 1e9, total: 2.5e9, failure: null };

/** What a person reads must never be the technical vocabulary the card replaces. */
const TECHNICAL = /127\.0\.0\.1|localhost|11434|\bport\b|endpoint|ollama pull|ollama serve|<code/i;

test('every state of the card, in every offered language, is free of addresses, ports and commands', () => {
  const views: LocalSetupView[] = [
    view({ state: 'absent' }),
    view({ state: 'stopped' }),
    view(),
    view({ state: 'hasModel', existing: 'gemma3:4b' }),
    view({ state: 'ready' }),
    view({ run: RUN }),
    view({ run: { ...RUN, phase: 'failed', failure: 'network' } }),
    view({ run: { ...RUN, phase: 'cancelled' } }),
  ];
  for (const locale of ['en', 'he', 'uk', 'es', 'fr'] as const) {
    withLocale(locale, () => {
      for (const v of views) assert.doesNotMatch(render(v), TECHNICAL, `${locale} ${v.state} ${v.run?.phase ?? ''}`);
    });
  }
});

test('Ollama missing: the button opens the official page in the browser; nothing is posted', () => {
  const html = render(view({ state: 'absent' }));
  assert.match(html, /href="https:\/\/ollama\.com\/download\/windows"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /local-setup\/start/);
});

test('no model: the size, the disk and the memory are stated, and the download sits behind a confirmation', () => {
  const html = render(view());
  assert.match(html, /about 2\.5 GB/);
  assert.match(html, /about 4\.5 GB \(free now: 80\.0 GB\)/);
  assert.match(html, /Memory in this computer: 8 GB/);
  assert.match(html, /may be slow on this computer/);
  assert.match(html, /popovertarget=/);
  assert.match(html, /action="\/settings\/ai\/local-setup\/start"/);
  assert.match(html, /name="model" value="qwen3:4b"/);
  assert.match(html, /href="#engines"/, 'the cloud alternative is offered');
});

test('no room on the disk: the download cannot be started', () => {
  const html = render(view({ preflight: preflight({ ...weak, freeDiskBytes: 1 * GB }), freeDiskBytes: 1 * GB }));
  assert.match(html, /not enough free disk space/);
  assert.doesNotMatch(html, /action="\/settings\/ai\/local-setup\/start"/);
  assert.match(html, /disabled/);
});

test('a run in flight: a progress bar, a live status line, Cancel and the poller', () => {
  const html = render(view({ run: RUN }));
  assert.match(html, /<progress[^>]*value="40"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /Downloading: 1\.0 of 2\.5 GB/);
  assert.match(html, /action="\/settings\/ai\/local-setup\/cancel"/);
  assert.match(html, /\/static\/local-ai-setup\.mjs/);
});

test('a model already here is only checked: the card says it is being got ready, not downloaded', () => {
  const html = render(view({ run: { ...RUN, phase: 'verifying', step: 'preparing', percent: null, completed: 0, total: 0 } }));
  assert.match(html, /Getting the model ready/);
  assert.doesNotMatch(html, /Downloading the model/);
});

test('a failure says what to do and offers Try again', () => {
  const html = render(view({ run: { ...RUN, phase: 'failed', failure: 'disk' } }));
  assert.match(html, /role="alert"/);
  assert.match(html, /Free up some space/);
  assert.match(html, /Try again/);
  assert.match(html, /action="\/settings\/ai\/local-setup\/start"/);
});

test('ready: the one sentence, in Hebrew too', () => {
  assert.match(render(view({ state: 'ready' })), /Local AI is ready to use\./);
  withLocale('he', () => assert.match(render(view({ state: 'ready' })), /ה-AI המקומי מוכן לשימוש\./));
  withLocale('he', () => assert.match(render(view()), /אפשר להשתמש ב-AI מקומי, אך הוא עשוי להיות איטי במחשב זה\./));
});

test('the state answer the page polls carries words and a percent, no raw message', () => {
  assert.deepEqual(runState(null), { phase: 'none', percent: null, line: '' });
  assert.deepEqual(runState(RUN), { phase: 'pulling', percent: 40, line: 'Downloading: 1.0 of 2.5 GB' });
  assert.equal(runLine({ ...RUN, phase: 'verifying' }), 'Checking that the model works…');
  assert.equal(runLine({ ...RUN, step: 'preparing', total: 0 }), 'Getting ready…');
});

test('the browser module polls while running and reloads once the run has ended', async () => {
  const modulePath = './public/local-ai-setup.mjs';
  const mod = (await import(modulePath)) as {
    stillRunning: (s: unknown) => boolean;
    barValue: (s: unknown) => number | null;
    init: (root: unknown, deps: Record<string, unknown>) => void;
  };
  assert.equal(mod.stillRunning({ phase: 'pulling' }), true);
  assert.equal(mod.stillRunning({ phase: 'ready' }), false);
  assert.equal(mod.barValue({ percent: 140 }), 100);
  assert.equal(mod.barValue({ percent: null }), null);

  const bar = { value: 0, removeAttribute: () => {} };
  const line = { textContent: '' };
  const card = { querySelector: (sel: string) => (sel === 'progress' ? bar : line) };
  const root = { querySelector: () => card };
  const answers = [{ phase: 'pulling', percent: 55, line: 'Downloading…' }, { phase: 'ready', percent: 100, line: '' }];
  let reloaded = 0;
  const queue: Array<() => Promise<void>> = [];
  mod.init(root, { fetchState: async () => answers.shift(), reload: () => reloaded++, schedule: (fn: () => Promise<void>) => queue.push(fn) });
  await queue.shift()!();
  assert.equal(bar.value, 55);
  assert.equal(line.textContent, 'Downloading…');
  await queue.shift()!();
  assert.equal(reloaded, 1);
  assert.equal(queue.length, 0, 'no more polling once it has ended');
});
