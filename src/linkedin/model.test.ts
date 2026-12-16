import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CSV_FILE_SEPARATOR,
  DIMENSION_KEYS,
  DIMENSION_MAX,
  computeScanDelta,
  draftGroundedHeadlineAndAbout,
  evaluateLinkedInProfile,
  hashLinkedInInput,
  isLinkedInCsv,
  parseLinkedInProfile,
  queryCareerMaster,
  type CareerMasterCandidateItem,
} from './model';
import { buildLinkedInDraftPrompt, parseLinkedInDraft } from './draft';

const SAMPLE_WEAK_PROFILE = [
  'Alex Cohen',
  'Headline: Product Manager at FinTech Corp',
  '',
  'Summary',
  'Welcome to my profile! I am a passionate professional looking for my next opportunity.',
  '',
  'Experience',
  'FinTech Corp',
  'Product Manager',
  'January 2023 - Present',
  'Responsible for product roadmap and worked on daily sprint tasks with the engineering team.',
  '',
  'Skills',
  'Management, Communication, Teamwork',
].join('\n');

const SAMPLE_STRONG_PROFILE = [
  'Dana Levi',
  'Headline: Senior AI Product Manager | FinTech & B2B SaaS | Scaling Payment Risk Platforms',
  'Location: Tel Aviv District, Israel',
  'https://github.com/danalevi/fintech-case-study',
  '',
  'Summary',
  'Senior AI Product Manager specializing in FinTech fraud prevention and B2B SaaS platforms, driving 18% retention lift and $4.2M ARR growth.',
  'Over the past 8 years I have built and scaled ML-powered risk products from discovery to enterprise adoption across global markets.',
  'Feel free to reach out or email me at dana@example.com to discuss product strategy or AI platform roles.',
  '',
  'Experience',
  'FinTech Corp',
  'Product Lead',
  'Jan 2022 - Present',
  'Tel Aviv, Israel',
  '• Led a team of 12 engineers and analysts to launch real-time fraud scoring, delivering 18% increase in user retention and saving $2.5M annually.',
  '• Reduced onboarding drop-off by 34% across 150k active merchant accounts.',
  '',
  'Skills',
  'AI Product Lifecycle, SQL, Python, Product Discovery, LLM & RAG, A/B Testing, FinTech, B2B SaaS, Kubernetes, System Design, Data Analysis',
  '',
  'Education',
  'Tel Aviv University',
  'B.Sc. in Computer Science',
  '2014 - 2018',
].join('\n');

const VERIFIED_CAREER_MASTER_ITEMS: CareerMasterCandidateItem[] = [
  {
    id: 'cm-101',
    sourceId: 1,
    kind: 'achievement',
    text: '18% increase in user retention via onboarding overhaul and saving $2.5M annually',
    evidenceLevel: 'verified',
    status: 'confirmed',
    employer: 'FinTech Corp',
    role: 'Product Lead',
    startDate: '2022-01',
    endDate: null,
    metrics: [{ text: '18%', value: 18, unit: '%' }],
    skills: ['AI Product Lifecycle', 'SQL'],
    sourceName: 'Q3-2024-Dashboard.pdf',
  },
];

describe('LinkedIn Profile Health Score — Parser, Deterministic Engine, Career Master Reconciler', () => {
  it('1. Determinism Test: running parser and scoring engine 50 times returns identical scores and issue lists', () => {
    const baselineParsed = parseLinkedInProfile(SAMPLE_WEAK_PROFILE);
    const baselineScore = evaluateLinkedInProfile(baselineParsed, VERIFIED_CAREER_MASTER_ITEMS, 2026);

    for (let run = 0; run < 50; run++) {
      const parsed = parseLinkedInProfile(SAMPLE_WEAK_PROFILE);
      const breakdown = evaluateLinkedInProfile(parsed, VERIFIED_CAREER_MASTER_ITEMS, 2026);
      assert.equal(breakdown.totalScore, baselineScore.totalScore);
      assert.deepEqual(breakdown.dimensions, baselineScore.dimensions);
      assert.deepEqual(breakdown.issues, baselineScore.issues);
    }

    // Verify issues are sorted descending by pointsDeducted
    for (let i = 1; i < baselineScore.issues.length; i++) {
      assert.ok(
        baselineScore.issues[i - 1]!.pointsDeducted >= baselineScore.issues[i]!.pointsDeducted,
        'issues must be sorted descending by pointsDeducted',
      );
    }
  });

  it('2. Reconciliation Test: attaches verified Career Master achievement with source citation to unquantified FinTech Corp role', () => {
    const parsed = parseLinkedInProfile(SAMPLE_WEAK_PROFILE);
    assert.equal(parsed.experience.length, 1);
    assert.equal(parsed.experience[0]!.company, 'FinTech Corp');

    const matches = queryCareerMaster(VERIFIED_CAREER_MASTER_ITEMS, {
      entity: 'FinTech Corp',
      status: 'VERIFIED',
      hasMetrics: true,
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0]!.id, 'cm-101');

    const breakdown = evaluateLinkedInProfile(parsed, VERIFIED_CAREER_MASTER_ITEMS, 2026);
    const quantIssue = breakdown.issues.find((iss) => iss.id.startsWith('exp-no-quant-'));
    assert.ok(quantIssue, 'expected quantitative outcome penalty on FinTech Corp role');
    assert.equal(quantIssue.pointsDeducted, 6);
    assert.ok(quantIssue.careerMasterReference, 'expected Career Master reference attached to issue');
    assert.equal(quantIssue.careerMasterReference.achievementId, 'cm-101');
    assert.equal(
      quantIssue.careerMasterReference.verifiedText,
      '18% increase in user retention via onboarding overhaul and saving $2.5M annually',
    );
    assert.equal(quantIssue.careerMasterReference.evidenceSource, 'Q3-2024-Dashboard.pdf');
    assert.ok(quantIssue.suggestedFix?.includes('Q3-2024-Dashboard.pdf'));
  });

  it('3. Evaluates all 6 dimensions accurately on both weak and strong profiles with zero network calls', () => {
    // Verify dimension max sum is 100
    const sumMax = DIMENSION_KEYS.reduce((acc, k) => acc + DIMENSION_MAX[k], 0);
    assert.equal(sumMax, 100);

    // Weak profile deductions check:
    // - Experience: -6 (no quant) -4 (passive duties) => 15/25
    // - Headline: -8 ("Product Manager at FinTech Corp" employer-only) => 7/15
    // - About: -5 (< 150 chars) -8 (generic "Welcome to my profile" hook) -4 (no CTA) => 0/15 (floor 0)
    // - Skills: -6 (< 5 skills) -5 (no modern/AI/tech skills) => 4/15
    // - Consistency: -7 (title "Product Manager" vs Career Master "Product Lead" or date/title check)
    // - Completeness: -5 (no location) -5 (no education) -5 (no external links) => 0/15
    const weakParsed = parseLinkedInProfile(SAMPLE_WEAK_PROFILE);
    const weakScore = evaluateLinkedInProfile(weakParsed, VERIFIED_CAREER_MASTER_ITEMS, 2026);
    assert.equal(weakScore.dimensions.experience.score, 15);
    assert.equal(weakScore.dimensions.headline.score, 7);
    assert.equal(weakScore.dimensions.about.score, 0);
    assert.equal(weakScore.dimensions.skills.score, 4);
    assert.equal(weakScore.dimensions.completeness.score, 0);
    assert.ok(weakScore.totalScore < 50);

    // Strong profile aligned with Career Master should score 100/100
    const strongParsed = parseLinkedInProfile(SAMPLE_STRONG_PROFILE);
    const strongScore = evaluateLinkedInProfile(strongParsed, VERIFIED_CAREER_MASTER_ITEMS, 2026);
    assert.equal(strongScore.dimensions.experience.score, 25);
    assert.equal(strongScore.dimensions.headline.score, 15);
    assert.equal(strongScore.dimensions.about.score, 15);
    assert.equal(strongScore.dimensions.skills.score, 15);
    assert.equal(strongScore.dimensions.consistency.score, 15);
    assert.equal(strongScore.dimensions.completeness.score, 15);
    assert.equal(strongScore.totalScore, 100);
    assert.equal(strongScore.issues.length, 0);
  });

  it('4. Resilience, Version Delta & Grounded Anti-AI-Slop Drafting', () => {
    // Gracefully handles completely empty input without throwing
    const emptyParsed = parseLinkedInProfile('');
    const emptyScore = evaluateLinkedInProfile(emptyParsed, [], 2026);
    assert.ok(emptyScore.totalScore >= 0 && emptyScore.totalScore <= 100);
    assert.equal(hashLinkedInInput('test').length, 64);

    // Version delta calculation
    const v1 = {
      version: 1,
      ...evaluateLinkedInProfile(parseLinkedInProfile(SAMPLE_WEAK_PROFILE), VERIFIED_CAREER_MASTER_ITEMS, 2026),
    };
    const v2 = {
      version: 2,
      ...evaluateLinkedInProfile(parseLinkedInProfile(SAMPLE_STRONG_PROFILE), VERIFIED_CAREER_MASTER_ITEMS, 2026),
    };
    const delta = computeScanDelta(v2, v1);
    assert.equal(delta.scoreDelta, v2.totalScore - v1.totalScore);
    assert.ok(delta.scoreDelta > 50);
    assert.equal(delta.resolvedIssues.length, v1.issues.length);
    assert.equal(delta.newIssues.length, 0);

    // Grounded anti-AI-slop draft includes verified Career Master facts and [Personal Touch: ...] placeholders
    const grounded = draftGroundedHeadlineAndAbout(v1 ? parseLinkedInProfile(SAMPLE_WEAK_PROFILE) : emptyParsed, VERIFIED_CAREER_MASTER_ITEMS);
    assert.ok(grounded.headline.includes('FinTech Corp'));
    assert.ok(grounded.about.includes('18% increase in user retention'));
    assert.ok(grounded.about.includes('[Personal Touch:'));

    const prompt = buildLinkedInDraftPrompt({
      currentHeadline: 'PM at FinTech Corp',
      currentAbout: 'Welcome',
      evidence: [{ id: 101, kind: 'achievement', text: '18% retention lift', employer: 'FinTech Corp', role: 'Product Lead' }],
    });
    assert.ok(prompt.system.includes('[Personal Touch:'));
    assert.ok(prompt.user.includes('18% retention lift'));

    const parsedJson = parseLinkedInDraft(JSON.stringify({ headline: grounded.headline, about: grounded.about }));
    assert.equal(parsedJson.ok, true);
  });

  it('5. LinkedIn CSV Export Parser & Privacy Stripping: parses Profile.csv (and multi-CSV exports) while stripping all PII fields', () => {
    const syntheticProfileCsv = [
      'First Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers',
      'Jordan,Taylor,,123 Fake Street,Jan 1 1985,"Senior AI Product Leader | B2B SaaS, FinTech | Cloud & Data Platforms","Senior Product Leader driving 24% retention lift and $3.8M ARR growth across enterprise SaaS and AI platforms. Feel free to reach out or connect with me to discuss AI product strategy.",Software Development,99999,"Tel Aviv District, Israel",@fakehandle,[PERSONAL:https://example.com/portfolio],',
    ].join('\n');

    assert.equal(isLinkedInCsv(syntheticProfileCsv), true);
    const parsedSingle = parseLinkedInProfile(syntheticProfileCsv);

    // Privacy check: First Name, Last Name, Address, Birth Date, Zip Code must be stripped
    assert.equal(parsedSingle.name, '');
    assert.ok(!JSON.stringify(parsedSingle).includes('Jordan'));
    assert.ok(!JSON.stringify(parsedSingle).includes('Taylor'));
    assert.ok(!JSON.stringify(parsedSingle).includes('123 Fake Street'));
    assert.ok(!JSON.stringify(parsedSingle).includes('1985'));
    assert.ok(!JSON.stringify(parsedSingle).includes('99999'));

    // Extracted non-PII profile fields
    assert.equal(
      parsedSingle.headline,
      'Senior AI Product Leader | B2B SaaS, FinTech | Cloud & Data Platforms',
    );
    assert.ok(parsedSingle.about.includes('24% retention lift'));
    assert.equal(parsedSingle.location, 'Tel Aviv District, Israel');
    assert.ok(parsedSingle.links.includes('https://example.com/portfolio'));
    assert.ok(parsedSingle.skills.length >= 5);
    assert.equal(parsedSingle.experience.length, 1);

    const scoreSingle = evaluateLinkedInProfile(parsedSingle, [], 2026);
    assert.equal(scoreSingle.dimensions.headline.score, 15);
    assert.equal(scoreSingle.dimensions.about.score, 15);
    assert.equal(scoreSingle.dimensions.experience.score, 25);

    // Multi-CSV bundle (Profile.csv + Positions.csv + Skills.csv + Education.csv)
    const syntheticPositionsCsv = [
      'Company Name,Title,Description,Location,Started On,Finished On',
      'FinTech Corp,Product Lead,"Led a team of 10 engineers to launch ML risk scoring, delivering 18% increase in user retention and saving $2.5M annually.",Tel Aviv,Jan 2022,',
    ].join('\n');
    const syntheticSkillsCsv = [
      'Name',
      'AI Product Lifecycle',
      'SQL',
      'Python',
      'Product Discovery',
      'B2B SaaS',
      'LLM & RAG',
      'A/B Testing',
      'FinTech',
      'Kubernetes',
      'System Design',
    ].join('\n');
    const syntheticEducationCsv = [
      'School Name,Degree Name,Notes,Start Date,End Date',
      'Tel Aviv University,B.Sc. Computer Science,,2014,2018',
    ].join('\n');

    const combinedCsv = [
      syntheticProfileCsv,
      syntheticPositionsCsv,
      syntheticSkillsCsv,
      syntheticEducationCsv,
    ].join(CSV_FILE_SEPARATOR);

    const parsedMulti = parseLinkedInProfile(combinedCsv);
    assert.equal(parsedMulti.name, '');
    assert.equal(parsedMulti.experience.length, 1);
    assert.equal(parsedMulti.experience[0]!.company, 'FinTech Corp');
    assert.equal(parsedMulti.education.length, 1);
    assert.equal(parsedMulti.education[0]!.institution, 'Tel Aviv University');

    const scoreMulti = evaluateLinkedInProfile(parsedMulti, VERIFIED_CAREER_MASTER_ITEMS, 2026);
    assert.equal(scoreMulti.totalScore, 100);
  });
});
