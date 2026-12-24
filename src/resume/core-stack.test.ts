import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postingDiscipline, reconcilePrimary, summaryWithCodeStack } from './core-stack';
import { BriefSchema, readKeywords, type MatchKeyword, type PostingBrief } from './prompts';
import { scoreMatch } from './score';

const brief = (family: string, posted_title: string): PostingBrief => BriefSchema.parse({ role: { posted_title, family }, keywords: [] });

const kw = (over: Partial<MatchKeyword> & { term: string }): MatchKeyword =>
  readKeywords([{ priority: 1, requirement: 'must', primary: false, status: 'present', aliases: [], ...over }])[0]!;

const alignment = { title: 'partial', summary: 'partial', recent_role: 'partial' } as const;

/**
 * Synthetic, shaped like a product-lead posting (read 2026-12-24): the title
 * term "AI agents" marked primary at priority 2 and unbacked, MCP primary and
 * present, the rest ordinary must-haves.
 */
const productLead = (): MatchKeyword[] => [
  kw({ term: 'AI agents', priority: 2, primary: true, status: 'cannot_claim' }),
  kw({ term: 'MCP', primary: true }),
  kw({ term: 'APIs' }),
  kw({ term: 'n8n' }),
  kw({ term: 'OAuth', status: 'cannot_claim' }),
  kw({ term: 'forward-deployed', status: 'cannot_claim' }),
  kw({ term: 'enterprise customers', status: 'add' }),
  kw({ term: 'founder', priority: 4, requirement: 'nice', status: 'cannot_claim' }),
];

test('a product leadership posting has no core-technology ceiling, whatever the model marked', () => {
  const b = brief('product management', 'Product Lead - External Agents');
  const before = scoreMatch(productLead(), alignment, 0);
  assert.equal(before.primaryTotal, 2);
  assert.equal(before.cap, 70, 'without the guard, one unbacked experience term holds the ceiling at 70');

  const out = reconcilePrimary(productLead(), b);
  assert.equal(out.discipline, 'non-technical');
  assert.deepEqual(out.dropped, ['AI agents', 'MCP']);
  const after = scoreMatch(out.keywords, alignment, 0);
  assert.equal(after.primaryTotal, 0);
  assert.equal(after.cap, null);
  // The must-haves still weigh: the keyword pool is the same, only the cap went.
  assert.equal(after.keywordTotal, before.keywordTotal);
  assert.equal(after.keywordEarned, before.keywordEarned);
  assert.equal(before.ceiling, 70);
  assert.ok((after.ceiling ?? 0) > 70, `the ceiling is no longer held at 70: ${after.ceiling}`);
  assert.ok((after.ceiling ?? 0) >= after.score, 'the ceiling is never under the score');
});

test('a title term is never a stack, even when the discipline is unknown', () => {
  const out = reconcilePrimary(productLead(), null);
  assert.equal(out.discipline, 'unknown');
  assert.deepEqual(out.dropped, ['AI agents']);
  const bd = scoreMatch(out.keywords, alignment, 0);
  assert.equal(bd.primaryTotal, 1);
  assert.equal(bd.primaryPresent, 1);
  assert.equal(bd.cap, null);
});

test('a hands-on engineering posting keeps its core stack and its cap', () => {
  const keywords = [
    kw({ term: 'Node.js', primary: true, status: 'cannot_claim' }),
    kw({ term: 'React', primary: true, status: 'cannot_claim' }),
    kw({ term: 'TypeScript', primary: true }),
    kw({ term: 'PostgreSQL' }),
  ];
  const out = reconcilePrimary(keywords, brief('backend platform engineering', 'Senior Node.js Engineer'));
  assert.equal(out.discipline, 'technical');
  assert.deepEqual(out.dropped, []);
  assert.deepEqual(out.keywords, keywords);
  const bd = scoreMatch(out.keywords, alignment, 0);
  assert.equal(bd.primaryTotal, 3);
  assert.equal(bd.cap, 45, 'one of three core technologies still caps the score');
});

test('where a posting sits: engineering words win, a known non-engineering discipline drops the stack, the rest is unknown', () => {
  const at = (family: string, title = '') => postingDiscipline(brief(family, title));
  assert.equal(at('product engineering'), 'technical');
  assert.equal(at('solutions engineering'), 'technical');
  assert.equal(at('front-end web development'), 'technical');
  assert.equal(at('engineering management'), 'technical');
  assert.equal(at('data science'), 'technical');
  assert.equal(at('product management'), 'non-technical');
  assert.equal(at('technical program management'), 'non-technical');
  assert.equal(at('business development'), 'non-technical');
  assert.equal(at('product design'), 'non-technical');
  assert.equal(at('analytics'), 'unknown');
  // The family says nothing: the posted title decides.
  assert.equal(at('agents', 'Product Lead - External Agents'), 'non-technical');
  assert.equal(at('agents', 'Senior Backend Developer'), 'technical');
  assert.equal(postingDiscipline(null), 'unknown');
});

test('the summary carries the count the code computed, not the model\'s', () => {
  const model = 'Primary stack 2/9 (Claude Code, Cursor, n8n present; MCP, OAuth absent) — strong fintech product leader with AI workflow experience.';
  assert.equal(
    summaryWithCodeStack(model, { primaryPresent: 1, primaryTotal: 2 }),
    'Primary stack 1/2 — strong fintech product leader with AI workflow experience.',
  );
  assert.equal(summaryWithCodeStack(model, { primaryPresent: 0, primaryTotal: 0 }), 'Strong fintech product leader with AI workflow experience.');
  assert.equal(summaryWithCodeStack('Primary stack 3/3: a close fit.', { primaryPresent: 3, primaryTotal: 3 }), 'Primary stack 3/3 — a close fit.');
  // Nothing to correct, or nothing to correct it with.
  assert.equal(summaryWithCodeStack('A close fit for the role.', { primaryPresent: 1, primaryTotal: 2 }), 'A close fit for the role.');
  assert.equal(summaryWithCodeStack(model, null), model);
});
