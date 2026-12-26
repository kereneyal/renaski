import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('the app shell uses the Renaski name and supplied mark', () => {
  const layout = readFileSync(join(__dirname, 'layout.tsx'), 'utf8');
  assert.match(layout, /t\('brand\.name'\)/);
  assert.match(layout, /Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01\.svg/);
  assert.doesNotMatch(layout, /renaski-mark\.png/);
  assert.doesNotMatch(layout, /<span class="leading-tight/);
  assert.doesNotMatch(layout, />AP</);
  assert.doesNotMatch(layout, /· Renaski/);
});

