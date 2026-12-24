import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPrimaryCorrection, type StoredComparison } from './core-stack-backfill';
import { loadKeywordMatcher } from './keyword-matcher';
import { BriefSchema, readKeywords, type MatchKeyword, type PostingBrief } from './prompts';
import { rescoreKeywords } from './rescore';
import { scoreMatch } from './score';

const brief = (family: string, posted_title: string): PostingBrief => BriefSchema.parse({ role: { posted_title, family }, keywords: [] });
const kw = (over: Partial<MatchKeyword> & { term: string }): MatchKeyword =>
  readKeywords([{ priority: 1, requirement: 'must', primary: false, status: 'present', aliases: [], ...over }])[0]!;
const alignment = { title: 'partial', summary: 'partial', recent_role: 'partial' } as const;
const TEXT = 'Product lead. Built MCP servers and APIs, automated flows in n8n.';

/** A comparison as the matcher stored it before core-stack.ts: its number is what its own keywords give. */
async function stored(keywords: MatchKeyword[], over: Partial<StoredComparison> = {}): Promise<StoredComparison> {
  const matcher = await loadKeywordMatcher();
  const seed = scoreMatch(keywords, alignment, 0);
  const { keywords: graded, next } = rescoreKeywords({ resumeText: TEXT, redFlags: [], breakdown: seed }, keywords, matcher);
  return { matchScore: next.score, keywords: graded, resumeText: TEXT, redFlags: [], breakdown: next, ...over };
}

/** Shaped like a product-lead posting: the title term marked primary at priority 2, MCP primary and present. */
const productLead = (): MatchKeyword[] => [
  kw({ term: 'AI agents', priority: 2, primary: true, status: 'cannot_claim' }),
  kw({ term: 'MCP', primary: true }),
  kw({ term: 'APIs' }),
  kw({ term: 'OAuth', status: 'cannot_claim', requirement: 'nice' }),
];

test('a product role loses its technology ceiling, and only the primary flags move', async () => {
  const matcher = await loadKeywordMatcher();
  const row = await stored(productLead());
  const plan = planPrimaryCorrection(row, brief('product management', 'Product Lead - External Agents'), matcher);
  assert.equal(plan.kind, 'correct');
  if (plan.kind !== 'correct') return;
  assert.deepEqual(plan.dropped, ['AI agents', 'MCP']);
  assert.equal(plan.before.primaryTotal, 2);
  assert.equal(plan.before.ceiling, 70);
  assert.equal(plan.after.primaryTotal, 0);
  assert.ok(plan.after.ceiling > plan.before.ceiling);
  const before = readKeywords(row.keywords);
  plan.keywords.forEach((k, i) => assert.deepEqual({ ...k, primary: false }, { ...before[i]!, primary: false }, 'statuses, levels and notes stay'));

  // Idempotent: the corrected row asks for nothing more.
  const again = planPrimaryCorrection({ ...row, keywords: plan.keywords, matchScore: plan.after.score, breakdown: rescoreKeywords({ resumeText: TEXT, redFlags: [], breakdown: scoreMatch(plan.keywords, alignment, 0) }, plan.keywords, matcher).next }, brief('product management', 'Product Lead'), matcher);
  assert.equal(again.kind, 'unchanged');
});

test('an engineering ceiling stands', async () => {
  const matcher = await loadKeywordMatcher();
  const row = await stored([kw({ term: 'Node.js', primary: true, status: 'cannot_claim' }), kw({ term: 'React', primary: true })]);
  const plan = planPrimaryCorrection(row, brief('software engineering', 'Senior Backend Engineer'), matcher);
  assert.deepEqual(plan, { kind: 'unchanged', kept: 2, undecided: false });
});

test('with no brief only the priority rule runs, and a technical-priority mark is reported undecided', async () => {
  const matcher = await loadKeywordMatcher();
  const title = await stored([kw({ term: 'AI agents', priority: 2, primary: true, status: 'cannot_claim' }), kw({ term: 'MCP', primary: true })]);
  const plan = planPrimaryCorrection(title, null, matcher);
  assert.equal(plan.kind, 'correct');
  if (plan.kind === 'correct') assert.deepEqual(plan.dropped, ['AI agents']);

  const tech = await stored([kw({ term: 'MCP', primary: true })]);
  assert.deepEqual(planPrimaryCorrection(tech, null, matcher), { kind: 'unchanged', kept: 1, undecided: true });
});

test('a row whose number its own keywords no longer give, or with no breakdown, is skipped', async () => {
  const matcher = await loadKeywordMatcher();
  const row = await stored(productLead());
  assert.deepEqual(planPrimaryCorrection({ ...row, matchScore: row.matchScore + 3 }, brief('product', 'Product Lead'), matcher), { kind: 'skip', reason: 'drift' });
  assert.deepEqual(planPrimaryCorrection({ ...row, breakdown: null }, brief('product', 'Product Lead'), matcher), { kind: 'skip', reason: 'unscored' });
});
