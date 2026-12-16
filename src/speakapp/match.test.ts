import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestRound, tokensOf, type RoundCandidate } from './match';

const round = (over: Partial<RoundCandidate> & { id: number }): RoundCandidate => ({
  name: 'Technical round',
  jobTitle: 'Backend Engineer',
  companyName: 'Acme',
  scheduledAt: null,
  ...over,
});

test('tokensOf drops stopwords, short tokens and case', () => {
  const t = tokensOf('Final Interview with Acme — Backend');
  assert.ok(t.has('acme'));
  assert.ok(t.has('backend'));
  assert.ok(!t.has('final')); // stopword
  assert.ok(!t.has('interview')); // stopword
  assert.ok(!t.has('with')); // stopword
});

test('company name in the title plus same day is a high-confidence match', () => {
  const day = new Date('2026-02-10T14:00:00Z');
  const s = suggestRound(
    { title: 'Acme Backend interview', date: day },
    [round({ id: 1, companyName: 'Acme', scheduledAt: new Date('2026-02-10T09:00:00Z') })],
  );
  assert.ok(s);
  assert.equal(s.roundId, 1);
  assert.equal(s.confidence, 'high'); // company 3 + sameDay 3 + title token 1 = 7
  assert.ok(s.reasons.includes('companyMatch'));
  assert.ok(s.reasons.includes('sameDay'));
});

test('date proximity alone never suggests — content signal required', () => {
  const day = new Date('2026-02-10T14:00:00Z');
  const s = suggestRound(
    { title: 'Weekly sync', date: day },
    [round({ id: 1, name: 'Chat', jobTitle: 'Nurse', companyName: 'Zenith', scheduledAt: day })],
  );
  assert.equal(s, null); // sameDay 3 clears the floor but there is no company/title/round-name overlap
});

test('a tie between two rounds fails closed', () => {
  const s = suggestRound(
    { title: 'Acme Backend', date: null },
    [
      round({ id: 1, companyName: 'Acme', jobTitle: 'Backend Engineer' }),
      round({ id: 2, companyName: 'Acme', jobTitle: 'Backend Engineer' }),
    ],
  );
  assert.equal(s, null);
});

test('a thin margin over the runner-up fails closed', () => {
  // Winner: company(3)+title(1)=4. Runner-up: company(3)=3. Margin 1 < MARGIN(2) → null.
  const s = suggestRound(
    { title: 'Acme Backend', date: null },
    [
      round({ id: 1, companyName: 'Acme', jobTitle: 'Backend Engineer', name: 'Chat' }),
      round({ id: 2, companyName: 'Acme', jobTitle: 'Nurse', name: 'Chat' }),
    ],
  );
  assert.equal(s, null);
});

test('weak evidence below the floor fails closed', () => {
  const s = suggestRound(
    { title: 'Backend', date: null },
    [round({ id: 1, companyName: 'Zenith', jobTitle: 'Backend Engineer', name: 'Chat' })],
  );
  assert.equal(s, null); // only one job-title token = score 1 < FLOOR(3)
});

test('no rounds yields no suggestion', () => {
  assert.equal(suggestRound({ title: 'Acme Backend', date: new Date() }, []), null);
});

test('deterministic: same inputs give the same result', () => {
  const rounds = [round({ id: 2, companyName: 'Acme', jobTitle: 'Backend Engineer', name: 'Platform' })];
  const rec = { title: 'Acme Backend Platform', date: null };
  assert.deepEqual(suggestRound(rec, rounds), suggestRound(rec, rounds));
});

test('a clear single winner with margin suggests it', () => {
  const s = suggestRound(
    { title: 'Acme Backend Platform', date: null },
    [
      round({ id: 1, companyName: 'Acme', jobTitle: 'Backend Engineer', name: 'Platform team' }),
      round({ id: 2, companyName: 'Zenith', jobTitle: 'Nurse', name: 'Chat' }),
    ],
  );
  assert.ok(s);
  assert.equal(s.roundId, 1);
});
