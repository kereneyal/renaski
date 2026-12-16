import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_NAME, APP_TAGLINE } from './brand';

test('ships the Renaski product identity', () => {
  assert.equal(APP_NAME, 'Renaski');
  assert.equal(APP_TAGLINE, 'Career Navigation System');
});
