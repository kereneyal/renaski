import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestApplicationMatches } from './application-match';

test('suggests a tracked application only when the email has sufficient overlap', () => {
  const candidates = [{ id: 7, title: 'Director of Product Growth', company: 'Payoneer' }, { id: 8, title: 'Platform Engineer', company: 'Acme' }];
  assert.deepEqual(suggestApplicationMatches('Your application: Payoneer Careers', 'We will not be moving forward with your application for Director of Product, Growth.', candidates), [{ id: 7, score: 5 }]);
  assert.deepEqual(suggestApplicationMatches('Newsletter', 'Company news this month.', candidates), []);
});
