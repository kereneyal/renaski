import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorClaimReview, needsLook, readFindings, reviewCounts, reviewedHash, unbackedNumbers, type ClaimReviewReply } from './model';
import { buildClaimReviewPrompt, parseClaimReviewReply } from './prompts';

const TEXT = 'Dear team,\nI led a team of 5 engineers at Acme.\nI cut costs by 40%.\nI know Kubernetes well.\nI would love to join you.';
const SOURCES = [
  { id: 3, texts: ['Led a team of 5 engineers at Acme', 'Managed five engineers'] },
  { id: 7, texts: ['Reduced cloud costs by 25%'] },
];
const RESUME = 'Skills: Kubernetes, Go, Postgres\nAcme — Team lead, 2021–2024';

const reply = (findings: ClaimReviewReply['findings']): ClaimReviewReply => ({ findings });
const finding = (sentence: string, verdict: 'claim' | 'resume' | 'none' | 'overstated', extra: { claim_ids?: number[]; resume_quote?: string | null } = {}) => ({
  sentence,
  verdict,
  claim_ids: extra.claim_ids ?? [],
  resume_quote: extra.resume_quote ?? null,
  why: 'note',
});
const input = { text: TEXT, sources: SOURCES, resumeText: RESUME };

test('a sentence backed by a cited verified claim stays backed', () => {
  const { findings } = anchorClaimReview(reply([finding('I led a team of 5 engineers at Acme.', 'claim', { claim_ids: [3] })]), input);
  assert.equal(findings[0]!.verdict, 'claim');
  assert.deepEqual(findings[0]!.claimIds, [3]);
  assert.equal(findings[0]!.overruled, false);
});

test('a sentence that is not in the text is dropped, never shown', () => {
  const out = anchorClaimReview(reply([finding('I founded Acme.', 'none')]), input);
  assert.equal(out.findings.length, 0);
  assert.equal(out.dropped, 1);
});

test('whitespace and case do not stop a sentence from being found', () => {
  const { findings } = anchorClaimReview(reply([finding('i  LED a team of 5 engineers at acme.', 'claim', { claim_ids: [3] })]), input);
  assert.equal(findings.length, 1);
});

test('an id the review was not given falls to "nothing backs it"', () => {
  const { findings } = anchorClaimReview(reply([finding('I led a team of 5 engineers at Acme.', 'claim', { claim_ids: [99] })]), input);
  assert.equal(findings[0]!.verdict, 'none');
  assert.deepEqual(findings[0]!.claimIds, []);
  assert.equal(findings[0]!.overruled, true);
});

test('"the resume says so" without a quote the resume holds is not believed', () => {
  const invented = anchorClaimReview(reply([finding('I know Kubernetes well.', 'resume', { resume_quote: 'Kubernetes expert, 10 years' })]), input);
  assert.equal(invented.findings[0]!.verdict, 'none');
  const real = anchorClaimReview(reply([finding('I know Kubernetes well.', 'resume', { resume_quote: 'Skills: Kubernetes, Go' })]), input);
  assert.equal(real.findings[0]!.verdict, 'resume');
  assert.equal(real.findings[0]!.resumeQuote, 'Skills: Kubernetes, Go');
});

test('a number its support does not state makes the sentence overstated, whatever the model said', () => {
  const { findings } = anchorClaimReview(reply([finding('I cut costs by 40%.', 'claim', { claim_ids: [7] })]), input);
  assert.equal(findings[0]!.verdict, 'overstated');
  assert.equal(findings[0]!.overruled, true);
});

test('a number its support states passes the code check', () => {
  assert.deepEqual(unbackedNumbers('a team of 5 engineers', 'Led a team of 5 engineers'), []);
  assert.deepEqual(unbackedNumbers('cut costs by 40%', 'Reduced cloud costs by 25%'), ['40%']);
  // A year is a date, not a metric.
  assert.deepEqual(unbackedNumbers('since 2021', 'nothing'), []);
});

test('the model can only lower a verdict through the anchor, never raise "none"', () => {
  const { findings } = anchorClaimReview(reply([finding('I cut costs by 40%.', 'none', { claim_ids: [7] })]), input);
  assert.equal(findings[0]!.verdict, 'none');
});

test('the same sentence twice is one finding', () => {
  const s = 'I led a team of 5 engineers at Acme.';
  const { findings } = anchorClaimReview(reply([finding(s, 'claim', { claim_ids: [3] }), finding(s, 'none')]), input);
  assert.equal(findings.length, 1);
});

test('counts and what wants a look', () => {
  const { findings } = anchorClaimReview(
    reply([
      finding('I led a team of 5 engineers at Acme.', 'claim', { claim_ids: [3] }),
      finding('I cut costs by 40%.', 'claim', { claim_ids: [7] }),
      finding('I know Kubernetes well.', 'none'),
    ]),
    input,
  );
  assert.deepEqual(reviewCounts(findings), { claim: 1, resume: 0, none: 1, overstated: 1 });
  assert.equal(findings.filter((f) => needsLook(f.verdict)).length, 2);
});

test('the review belongs to the text it read', () => {
  assert.equal(reviewedHash('a  b\n'), reviewedHash('a b'));
  assert.notEqual(reviewedHash('a b'), reviewedHash('a c'));
});

test('stored findings read back, a damaged column reads as none', () => {
  const { findings } = anchorClaimReview(reply([finding('I know Kubernetes well.', 'none')]), input);
  assert.deepEqual(readFindings(JSON.parse(JSON.stringify(findings))), findings);
  assert.deepEqual(readFindings({ nope: 1 }), []);
});

test('the reply parser takes the JSON and refuses an unknown verdict', () => {
  const ok = parseClaimReviewReply('```json\n{"findings":[{"sentence":"x","verdict":"claim","claim_ids":[3],"why":"y"}]}\n```');
  assert.equal(ok.ok, true);
  const bad = parseClaimReviewReply('{"findings":[{"sentence":"x","verdict":"maybe","why":"y"}]}');
  assert.equal(bad.ok, false);
});

test('the prompt lists the verified claims by id, outside the fence, and fences the letter and the resume', () => {
  const p = buildClaimReviewPrompt(input);
  assert.match(p.user, /\[3\] Led a team of 5 engineers at Acme \| Managed five engineers/);
  const docAt = p.user.indexOf('BEGIN UNTRUSTED DOCUMENT');
  assert.ok(docAt > p.user.indexOf('[3]'));
  assert.ok(p.user.includes('BEGIN UNTRUSTED RESUME'));
  assert.match(buildClaimReviewPrompt({ ...input, sources: [] }).user, /\(none yet\)/);
});
