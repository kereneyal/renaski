import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ParsedMail } from './eml';
import { parseEml } from './eml';
import { mailJobId, type MailCandidate } from './extract';
import { buildAllowlist } from './gmail-import-policy';
import { planImport, undoVerdict, judgeRelevance, judgeRelevanceAcross, limitedSliceEnd, trustedEmployer, providerOf, senderSupport, type ImportedJobFacts } from './gmail-import-plan';
import { normalizeUrlKey } from '../text-utils';

/* Synthetic fixtures only: invented addresses, companies, links and postings. Nothing here is a real employer or a real sender. */

const INDEED_SENDER = 'jobs-alerts@indeed.com';
const UNKNOWN_SENDER = 'alerts@example-alerts.test';
const NOW = new Date('2026-12-22T09:00:00.000Z');
const allowlist = buildAllowlist({ senders: [INDEED_SENDER, UNKNOWN_SENDER, 'jobs@linkedin.com', 'alerts@himalayas.app'], domains: [] }).allowlist;

const pmProfile = { id: 1, countries: [], regions: [], cities: [], workplace: [], includedTitles: ['Senior Product Manager'], excludedTerms: [], seniority: ['senior'], careerSourceId: null };
const pmCareer = [
  { id: 1, kind: 'role', status: 'confirmed', evidenceLevel: 'verified', employer: 'Synthetic Works', role: 'Senior Product Manager', skills: ['roadmap', 'analytics', 'stakeholder management'], metrics: ['grew activation 20%'], text: 'Led product roadmap and analytics for a payments platform.' },
  { id: 2, kind: 'achievement', status: 'confirmed', evidenceLevel: 'user_confirmed', employer: 'Synthetic Works', role: 'Senior Product Manager', skills: ['analytics'], metrics: ['cut churn 10%'], text: 'Reduced churn with analytics-driven experiments.' },
];
const pmText = 'We are looking for a Senior Product Manager to own the roadmap, run analytics, and manage stakeholders across a payments platform. Five years of product experience expected.';

const judgeWith = (careerItems: readonly unknown[]) => (candidate: MailCandidate) =>
  judgeRelevance(candidate, { profile: pmProfile, careerItems: careerItems as never, claims: [] });
const strong = () => judgeWith(pmCareer);
const noEvidence = () => judgeWith([]);

/** A message as the sender's dedicated layout reads it. The body is the synthetic text given. */
const mailFrom = (address: string, body: string[]): ParsedMail => parseEml(new TextEncoder().encode(
  [`From: Synthetic Alerts <${address}>`, 'Subject: Synthetic job alert', 'Date: Mon, 21 Dec 2026 09:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', ...body].join('\r\n'),
));
const indeedMail = (body: string[]) => mailFrom(INDEED_SENDER, body);
const indeedLink = (n: number, extra = '') => `https://www.indeed.com/viewjob?jk=synthetic${String(n).padStart(4, '0')}${extra}`;

const plan = (messages: ParsedMail[], extra: Partial<Parameters<typeof planImport>[0]> = {}) =>
  // The default judge says high, so these tests exercise the mechanics after relevance. Relevance has its own tests with the real judge.
  planImport({ messages, now: NOW, allowlist, maxCandidates: 25, maxImported: 10, existingExternalIds: new Set(), judge: () => 'high', verifiedSources: ['indeed', 'linkedin', 'himalayas'], ...extra });

describe('planImport: a source that has not passed the layout check is preview-only', () => {
  it('with no verified source, a relevant posting is refused as SOURCE_PREVIEW_ONLY and nothing is written', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(41)])], { verifiedSources: [] });
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.SOURCE_PREVIEW_ONLY, 1);
  });

  it('the preview-only item carries only the title, the source and the reason', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(43)])], { verifiedSources: [] });
    assert.deepEqual(result.previewOnly, [{ title: 'Senior Product Manager', source: 'indeed', reason: 'SOURCE_PREVIEW_ONLY' }]);
  });

  it('an unverified source does not block a verified one', () => {
    const linkedin = mailFrom('jobs@linkedin.com', ['Senior Product Manager at Synthetic Works Ltd · Remote', 'https://www.linkedin.com/jobs/view/3456789012/?trackingId=x', '', pmText]);
    const indeed = indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(42)]);
    const result = plan([linkedin, indeed], { verifiedSources: ['linkedin'] });
    assert.deepEqual(result.writable.map((r) => r.provider), ['linkedin']);
    assert.equal(result.refused.SOURCE_PREVIEW_ONLY, 1);
  });
});

describe('planImport: what is written', () => {
  it('a strong posting from a known board becomes a row with its own title, employer, location, canonical link and description', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(1, '&utm_source=alert'), '', 'Job description', pmText, ''])]);
    assert.equal(result.writable.length, 1);
    const row = result.writable[0]!;
    assert.equal(row.title, 'Senior Product Manager');
    assert.equal(row.companyName, 'Synthetic Works Ltd');
    assert.equal(row.location, 'Remote');
    assert.equal(row.url, indeedLink(1));
    assert.equal(row.provider, 'indeed');
    assert.equal(row.atsTenant, null, 'no board names an ATS tenant');
    assert.equal(row.externalId, mailJobId(normalizeUrlKey(indeedLink(1))!));
    assert.ok(row.description.includes(pmText));
  });

  it('a LinkedIn and a Himalayas layout are written too', () => {
    const linkedin = mailFrom('jobs@linkedin.com', ['Senior Product Manager at Synthetic Works Ltd · Remote', 'https://www.linkedin.com/jobs/view/3456789012/?trackingId=x', '', pmText]);
    const himalayas = mailFrom('alerts@himalayas.app', ['Senior Product Manager at Synthetic Works Ltd | Remote', 'https://himalayas.app/companies/synthetic-works/jobs/pm-1?ref=newsletter', '', pmText]);
    const result = plan([linkedin, himalayas]);
    assert.deepEqual(result.writable.map((r) => [r.provider, r.location, r.url]), [
      ['linkedin', 'Remote', 'https://www.linkedin.com/jobs/view/3456789012'],
      ['himalayas', 'Remote', 'https://himalayas.app/companies/synthetic-works/jobs/pm-1'],
    ]);
  });

  it('v3: a LinkedIn comm job link with no resolved employer is refused as COMPANY_UNRESOLVED, and no job is written', () => {
    const linkedin = mailFrom('jobs@linkedin.com', ['Engineer', 'https://www.linkedin.com/comm/jobs/view/3456789014/?trackingId=x', '']);
    const result = plan([linkedin]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.COMPANY_UNRESOLVED, 1);
  });

  it('v3: a Himalayas message whose only link is a tracking link writes no job; the posting is refused without a canonical link', () => {
    // The text layout still matches the title line, so the posting exists with no canonical link and is refused as URL_INVALID.
    const himalayas = mailFrom('alerts@himalayas.app', ['Senior Product Manager at Synthetic Works Ltd | Remote', 'https://track.synthetic.test/a1/b2/c3/d4/e5', '', pmText]);
    const result = plan([himalayas]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.URL_INVALID, 1);
  });

  it('a sender not on the allowlist is rejected and its links are never read', () => {
    const outside = mailFrom('someone@other.test', ['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(2)]);
    const result = plan([outside]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.counts.rejected, 1);
    assert.equal(result.counts.candidates, 0);
  });

  it('an allowlisted sender from a board this version does not parse is PARSER_UNSUPPORTED: nothing is read for postings', () => {
    const result = plan([mailFrom(UNKNOWN_SENDER, ['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(3)])]);
    assert.deepEqual(result.writable, []);
    assert.deepEqual(result.refused, { PARSER_UNSUPPORTED: 1 });
    assert.equal(result.counts.candidates, 0);
  });

  it('a message with no sender address is rejected, never written', () => {
    const noFrom: ParsedMail = { ...indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(4)]), from: null };
    assert.deepEqual(plan([noFrom]).writable, []);
  });

  it('a posting already stored is a duplicate, and the same posting in two mails is written once', () => {
    const stored = mailJobId(normalizeUrlKey(indeedLink(5))!);
    const storedRun = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(5)])], { existingExternalIds: new Set([stored]) });
    assert.equal(storedRun.counts.duplicate, 1);
    assert.deepEqual(storedRun.writable, []);
    const twice = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(6)]), indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(6, '&utm_medium=x')])]);
    assert.equal(twice.writable.length, 1);
    assert.equal(twice.counts.duplicate, 1);
  });

  it('the import cap sends the rest to review, and nothing relevant is dropped silently', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(7), '', 'Senior Product Manager at Synthetic Works Ltd', indeedLink(8)])], { maxImported: 1 });
    assert.equal(result.writable.length, 1);
    assert.equal(result.counts.review, 1);
  });

  it('the candidate limit bounds what is considered in the whole run', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(9), '', 'Senior Product Manager at Synthetic Works Ltd', indeedLink(10)])], { maxCandidates: 1 });
    assert.equal(result.counts.candidates, 1);
    assert.equal(result.writable.length, 1);
  });

  it('the same input always gives the same plan', () => {
    const messages = [indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(11)])];
    assert.deepEqual(plan(messages), plan(messages));
  });
});

describe('planImport: relevance decides what is written, with negatives', () => {
  const two = indeedMail([
    'Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(21), '', 'Job description', pmText, '',
    'Chef at Synthetic Works Ltd - Berlin', indeedLink(22), '', 'Job description', 'Cook dinner for guests in a busy kitchen every evening, plating dishes for the dining room.',
  ]);

  it('a strong match is written; a non-matching posting is rejected, not written', () => {
    const result = plan([two], { judge: strong() });
    assert.deepEqual(result.writable.map((r) => r.title), ['Senior Product Manager']);
    assert.equal(result.counts.rejected, 1);
  });

  it('with no career evidence nothing is written: every posting is unscored and goes to review', () => {
    const result = plan([two], { judge: noEvidence() });
    assert.deepEqual(result.writable, []);
    assert.equal(result.counts.review, 2);
  });

  it('a title-only posting (no description) is not written by the real judge', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', indeedLink(23)])], { judge: strong() });
    assert.deepEqual(result.writable, []);
    assert.equal(result.counts.candidates, 1);
  });

  it('a link that is not canonical is never written, even when the judge says high', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', 'https://www.indeed.com/rc/clk?jk=synthetic0031'])], { judge: () => 'high' });
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.URL_INVALID, 1);
  });
});

describe('planImport: what is refused, and why', () => {
  it('a digest title ("10 more jobs") is never a job', () => {
    const result = plan([indeedMail(['10 more jobs at Synthetic Works Ltd', indeedLink(41)])]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.DIGEST_TITLE, 1);
  });

  it('a relevant posting without a trusted employer is COMPANY_UNRESOLVED, not written', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic - Works - Remote', indeedLink(42)])]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.COMPANY_UNRESOLVED, 1);
  });

  it('a relevant posting whose link is not canonical is URL_INVALID, not written', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd', 'https://www.indeed.com/rc/clk?jk=synthetic0043'])]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.URL_INVALID, 1);
  });

  it('an employer that is a board name is not trusted, even from a parsed layout', () => {
    const result = plan([indeedMail(['Senior Product Manager at Indeed', indeedLink(44)])]);
    assert.deepEqual(result.writable, []);
    assert.equal(result.refused.COMPANY_UNRESOLVED, 1);
  });
});

describe('judgeRelevance: verified claims help, and never make a posting high alone', () => {
  const claim = { id: 9, type: 'role', canonicalText: 'Led product roadmap and analytics; manages stakeholders on a payments platform', skills: ['roadmap', 'analytics', 'stakeholder management'], role: 'Senior Product Manager', employer: 'Synthetic Works' };
  const match: MailCandidate = { key: 'k1', url: indeedLink(61), title: 'Senior Product Manager', company: 'Synthetic Works Ltd', context: 'Remote', descriptionPreview: pmText, confidence: 'high', reasons: [] };
  const other: MailCandidate = { key: 'k2', url: indeedLink(62), title: 'Chef', company: 'Other Kitchen Ltd', context: '', descriptionPreview: 'Cook dinner for guests in a busy kitchen every evening.', confidence: 'high', reasons: [] };
  const ctx = (careerItems: readonly unknown[], claims: readonly unknown[]) => ({ profile: pmProfile, careerItems: careerItems as never, claims: claims as never });

  it('a posting is judged on the profile it fits best, whatever the order of the profiles', () => {
    const pmCtx = { profile: pmProfile, careerItems: pmCareer as never, claims: [] as never };
    const otherCtx = { profile: { ...pmProfile, id: 2, includedTitles: ['Chef'], seniority: [] }, careerItems: [] as never, claims: [] as never };
    const best = judgeRelevance(match, pmCtx);
    assert.equal(judgeRelevanceAcross(match, [otherCtx, pmCtx]), best);
    assert.equal(judgeRelevanceAcross(match, [pmCtx, otherCtx]), best);
  });

  it('with no active profile, a posting is unscored, not high', () => {
    assert.equal(judgeRelevanceAcross(match, []), 'unscored');
  });

  it('a verified claim alone is never high, even for a matching posting', () => {
    assert.notEqual(judgeRelevance(match, ctx([], [claim])), 'high');
  });

  it('a claim with a confirmed career item that matches the posting structurally can reach high', () => {
    assert.equal(judgeRelevance(match, ctx(pmCareer, [claim])), 'high');
  });

  it('a claim never turns a non-matching posting into a match', () => {
    assert.notEqual(judgeRelevance(other, ctx(pmCareer, [claim])), 'high');
    assert.notEqual(judgeRelevance(other, ctx([], [claim])), 'high');
  });

  it('claims alone, with career items that do not match structurally, do not produce high', () => {
    const unrelated = [{ id: 5, kind: 'role', status: 'confirmed', evidenceLevel: 'verified', employer: 'Unrelated Co', role: 'Chef', skills: ['cooking'], metrics: [], text: 'Cooked for a dining room.' }];
    assert.notEqual(judgeRelevance(match, ctx(unrelated, [claim])), 'high');
  });
});

describe('trustedEmployer', () => {
  it('accepts a named employer, folded to NFC', () => {
    assert.equal(trustedEmployer('Synthetic Works Ltd', 'indeed.com'), 'Synthetic Works Ltd');
    assert.equal(trustedEmployer('Café Synthetic', 'indeed.com'), 'Café Synthetic');
  });

  it('refuses empty, mailbox and board names, placeholders and the sender brand', () => {
    assert.equal(trustedEmployer(null, 'indeed.com'), null);
    assert.equal(trustedEmployer('', 'indeed.com'), null);
    assert.equal(trustedEmployer('x', 'indeed.com'), null);
    assert.equal(trustedEmployer('LinkedIn', 'linkedin.com'), null);
    assert.equal(trustedEmployer('Unknown', 'indeed.com'), null);
    assert.equal(trustedEmployer('Indeed', 'indeed.com'), null);
  });
});

describe('providerOf', () => {
  it('labels the known boards, subdomains included, and everything else other', () => {
    assert.equal(providerOf('indeed.com'), 'indeed');
    assert.equal(providerOf('uk.indeed.com'), 'indeed');
    assert.equal(providerOf('linkedin.com'), 'linkedin');
    assert.equal(providerOf('himalayas.app'), 'himalayas');
    assert.equal(providerOf('example-alerts.test'), 'other');
    assert.equal(providerOf('indeed.com.evil.test'), 'other');
    assert.equal(providerOf(null), 'other');
  });
});

describe('judgeRelevance', () => {
  it('without any career evidence the verdict is unscored: never high', () => {
    const candidate: MailCandidate = { key: 'k', url: indeedLink(51), title: 'Senior Product Manager', company: 'Synthetic Works Ltd', context: 'Remote', confidence: 'high', reasons: [] };
    assert.equal(judgeRelevance(candidate, { profile: pmProfile, careerItems: [], claims: [] }), 'unscored');
  });
});

describe('undoVerdict', () => {
  const clean: ImportedJobFacts = { status: 'NEW', appliedAt: null, pipelineStage: null, applicationNotes: null, descriptionOriginal: null, stageEventCount: 0, interactionCount: 0, documentCount: 0, hasPack: false };
  it('an untouched job is removed', () => {
    assert.equal(undoVerdict(clean), 'remove');
  });
  it('any sign of the person having acted keeps the job', () => {
    const changes: Partial<ImportedJobFacts>[] = [
      { status: 'APPLIED' },
      { status: 'SAVED' },
      { appliedAt: new Date() },
      { pipelineStage: 'interview' },
      { applicationNotes: 'a note' },
      { descriptionOriginal: 'the original text' },
      { stageEventCount: 1 },
      { interactionCount: 1 },
      { documentCount: 1 },
      { hasPack: true },
    ];
    for (const change of changes) assert.equal(undoVerdict({ ...clean, ...change }), 'keep-changed', JSON.stringify(change));
  });
  it('a blank note is not a change', () => {
    assert.equal(undoVerdict({ ...clean, applicationNotes: '   ' }), 'remove');
  });
});

describe('sender support: what a saved sender can do', () => {
  it('Indeed, including its subdomains, is the one auto-import source', () => {
    assert.equal(senderSupport('jobs-alerts@indeed.com'), 'auto');
    assert.equal(senderSupport('match@jobalert.indeed.com'), 'auto');
  });

  it('LinkedIn, Himalayas and Glassdoor are known boards that stay preview only', () => {
    assert.equal(senderSupport('alerts@linkedin.com'), 'preview');
    assert.equal(senderSupport('alerts@himalayas.app'), 'preview');
    assert.equal(senderSupport('alerts@glassdoor.com'), 'preview');
  });

  it('any other domain is unsupported, and a look-alike domain is not a known board', () => {
    assert.equal(senderSupport('news@other-board.test'), 'unsupported');
    assert.equal(senderSupport('news@indeed.com.example-private.test'), 'unsupported');
  });
});

describe('planImport: the candidate limit stops at a posting and says where', () => {
  it('postings past the limit are not planned, and the message they start in is the stop point', () => {
    const first = indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(71), 'Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(72)]);
    const second = indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(73)]);
    const third = indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(74)]);
    const result = plan([first, second, third], { maxCandidates: 2 });
    assert.equal(result.counts.candidates, 2);
    assert.equal(result.limitIndex, 1, 'the second message holds the first posting past the limit');
    assert.equal(result.counts.messages, 2, 'the message after the stop point is not counted');
  });

  it('no stop point when the postings fit the limit exactly', () => {
    const result = plan([indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(75)])], { maxCandidates: 1 });
    assert.equal(result.limitIndex, null);
  });

  it('each posting that is not written is listed with its classification and reason, and no link', () => {
    const judge = (c: MailCandidate) => (c.title.includes('Chef') ? 'other' : 'unscored');
    const result = plan(
      [
        indeedMail(['Chef at Other Kitchen Ltd - Remote', indeedLink(76)]),
        indeedMail(['Senior Product Manager at Synthetic Works Ltd - Remote', indeedLink(77)]),
      ],
      { judge },
    );
    const skipped = result.postings.find((p) => p.verdict === 'skipped');
    const review = result.postings.find((p) => p.verdict === 'review');
    assert.deepEqual(skipped && { reason: skipped.reason, source: skipped.source }, { reason: 'BELOW_STRONG', source: 'indeed' });
    assert.deepEqual(review && { reason: review.reason, source: review.source }, { reason: 'NOT_ENOUGH_EVIDENCE', source: 'indeed' });
    assert.ok(!JSON.stringify(result.postings).includes('jk=synthetic'), 'no link in the listed postings');
  });
});

describe('limitedSliceEnd: a limited slice ends after the newest unplanned message, and always moves the cursor', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 11, 23, 12, 0, s));
  const received = [t(50), t(40), t(30), t(20)];

  it('ends one second after the newest message from the stop point on', () => {
    assert.equal(limitedSliceEnd(t(59), t(0), 1, received)?.getTime(), t(41).getTime());
  });

  it('never ends past the slice end', () => {
    assert.equal(limitedSliceEnd(t(40), t(0), 1, received)?.getTime(), t(40).getTime());
  });

  it('returns null when it would not move the cursor past its floor', () => {
    assert.equal(limitedSliceEnd(t(59), t(41), 1, received), null);
  });

  it('a missing receive time (epoch) cannot move the cursor, so the slice fails safely', () => {
    const epoch = new Date(0);
    assert.equal(limitedSliceEnd(t(59), t(0), 0, [epoch]), null);
  });
});

describe('planImport: non-job links never use up the processing limit', () => {
  it('a LinkedIn message with one job and two non-job links counts one candidate and reaches no limit', () => {
    const mail = mailFrom('jobs@linkedin.com', [
      'Director of Product - IL at Synthetic Works · Remote',
      'https://www.linkedin.com/jobs/view/3456789031',
      '',
      'https://www.linkedin.com/comm/premium?trk=y',
      'https://www.linkedin.com/comm/manage/alerts?trk=z',
    ]);
    const result = plan([mail], { maxCandidates: 1 });
    assert.equal(result.counts.candidates, 1);
    assert.equal(result.limitIndex, null);
    assert.deepEqual(result.postings, []);
  });
});
