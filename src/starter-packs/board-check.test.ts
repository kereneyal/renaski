import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeBoard, measureMarkets, namesCompany, titleFamily, type BoardPosting, type CandidateBoard } from './board-check';

const acme: CandidateBoard = { name: 'Acme Robotics', segment: 'us-product', atsType: 'GREENHOUSE', atsToken: 'acme', country: 'US' };
const post = (location: string, description = 'Join Acme Robotics to build things.'): BoardPosting => ({ location, description });

test('a board the vendor names after the company, with a US role, is verified', () => {
  const v = judgeBoard(acme, { boardName: 'Acme Robotics, Inc.', postings: [post('San Francisco, CA'), post('London, UK')] });
  assert.equal(v.verdict, 'verified');
  assert.equal(v.identity, 'board_name');
  assert.equal(v.jobs, 2);
  assert.equal(v.inCountry, 1);
});

test('a board name that runs the words together is the same company', () => {
  assert.equal(judgeBoard({ ...acme, name: 'HigherLogic' }, { boardName: ' Higher Logic', postings: [post('Remote - US', 'x')] }).identity, 'board_name');
});

test('a board named after someone else is never verified, whatever it lists', () => {
  const v = judgeBoard(acme, { boardName: 'Acme Paints', postings: [post('New York, NY')] });
  assert.equal(v.verdict, 'unverified');
  assert.deepEqual(v.reasons, ['board_names_someone_else']);
});

test('an empty board is unverified: a 200 alone proves nothing', () => {
  const v = judgeBoard(acme, { boardName: 'Acme Robotics', postings: [] });
  assert.equal(v.verdict, 'unverified');
  assert.deepEqual(v.reasons, ['no_open_jobs']);
});

test('a board with no role in the country stays out of that country\'s pack', () => {
  const v = judgeBoard({ ...acme, country: 'IL' }, { boardName: 'Acme Robotics', postings: [post('Austin, TX'), post('Berlin, Germany')] });
  assert.equal(v.verdict, 'unverified');
  assert.deepEqual(v.reasons, ['none_in_country']);
});

test('where the vendor names nobody, most postings must name the company', () => {
  const ashby = { ...acme, atsType: 'ASHBY' };
  assert.equal(judgeBoard(ashby, { boardName: null, postings: [post('Remote - US'), post('Seattle, WA')] }).identity, 'posting_text');
  const v = judgeBoard(ashby, { boardName: null, postings: [post('Remote - US', 'We build paint.'), post('Seattle, WA', 'Paint.')] });
  assert.equal(v.verdict, 'unverified');
  assert.deepEqual(v.reasons, ['identity_unproven']);
});

test('remote in the US is counted apart from remote anywhere', () => {
  const v = judgeBoard(acme, { boardName: 'Acme Robotics', postings: [post('Remote - United States'), post('Remote, Worldwide'), post('Tel Aviv, Israel')] });
  assert.equal(v.remoteInCountry, 1);
  assert.equal(v.worldwide, 1);
});

test('namesCompany reads whole words through the one normaliser', () => {
  assert.equal(namesCompany('Careers at The Acme Robotics Company', 'Acme Robotics'), true);
  assert.equal(namesCompany('Acmerobotics', 'Acme Robotics'), false);
  assert.equal(namesCompany('Square (Block)', 'Block'), true);
  assert.equal(namesCompany('', 'Acme'), false);
});

test('titleFamily reads a posting title through the title gate, a level never hiding the family', () => {
  assert.equal(titleFamily('Senior Product Manager'), 'product');
  assert.equal(titleFamily('Staff Software Engineer, Payments'), 'engineering');
  assert.equal(titleFamily('Principal Security Researcher'), 'security');
  assert.equal(titleFamily('Barista'), null);
});

test('measureMarkets counts roles by family per country and for worldwide remote', () => {
  const m = measureMarkets([
    { title: 'Senior Backend Engineer', location: 'Tel Aviv, Israel', description: '' },
    { title: 'Account Executive', location: 'Tel Aviv, Israel', description: '' },
    { title: 'Office Manager', location: 'Haifa, Israel', description: '' },
    { title: 'Backend Engineer', location: 'Remote - Worldwide', description: '' },
  ]);
  const il = m.markets.find((x) => x.country === 'IL');
  assert.equal(il?.roles, 3);
  assert.deepEqual(il?.families, { engineering: 1, sales: 1, admin: 1 });
  assert.equal(m.worldwide, 1);
  assert.deepEqual(m.worldwideFamilies, { engineering: 1 });
});
