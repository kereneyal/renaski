import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import type { Profile } from './generated/prisma/client';
import * as classifierMod from './classifier';
import * as prefilterMod from './classifier-prefilter';
import * as extractMod from './jobs/posting-extract';
import * as resumeMod from './resume/prompts';
import * as verifyMod from './verification/prompts';
import * as screenMod from './screening/prompts';
import * as rubricMod from './screening/rubric';
import * as claimReviewMod from './claim-review/prompts';
import * as speakAppDebriefMod from './speakapp/debrief';
import * as interviewPrepMod from './interviews/prep';
import * as interviewRehearsalMod from './interviews/rehearsal';
import * as storyPackMod from './stories/pack';
import * as practiceMod from './stories/practice';
import * as linkedinDraftMod from './linkedin/draft';
import * as generateMod from './stories/generate';
import * as hiringBriefMod from './stories/hiring-brief';
import * as discoverTitleSuggestionsMod from './discover/title-suggestions';
import * as discoverDeepEvalMod from './discover/deep-eval';
import { fenceClose, fenceOpen } from './prompt-fence';

/*
 * The F12 guard (ADR 0022). Two rosters are DERIVED — from the modules' own
 * exports and from a walk of src/ — so a prompt builder or an AI call site
 * added later cannot quietly skip the fence. Only the "how do I call it"
 * half is written by hand, because inventing arguments by reflection is the
 * kind of cleverness that breaks on the next signature change.
 */

/* CommonJS output (no "type": "module" in package.json), so __dirname is the src root. */
const SRC = __dirname;
const BUILDER_RE = /^build[A-Za-z]*Prompt$/;

/** Every module that owns a prompt builder. New module → add it here and to CASES. */
const PROMPT_MODULES: Record<string, Record<string, unknown>> = {
  'classifier.ts': classifierMod,
  'classifier-prefilter.ts': prefilterMod,
  'jobs/posting-extract.ts': extractMod,
  'resume/prompts.ts': resumeMod,
  'verification/prompts.ts': verifyMod,
  'screening/prompts.ts': screenMod,
  'claim-review/prompts.ts': claimReviewMod,
  'speakapp/debrief.ts': speakAppDebriefMod,
  'interviews/prep.ts': interviewPrepMod,
  'interviews/rehearsal.ts': interviewRehearsalMod,
  'stories/pack.ts': storyPackMod,
  'stories/practice.ts': practiceMod,
  'linkedin/draft.ts': linkedinDraftMod,
  'stories/generate.ts': generateMod,
  'stories/hiring-brief.ts': hiringBriefMod,
  'discover/title-suggestions.ts': discoverTitleSuggestionsMod,
  'discover/deep-eval.ts': discoverDeepEvalMod,
};

/**
 * Files allowed to call the provider directly. Each either goes through a
 * builder in CASES, or embeds no outside text at all — the reason is stated
 * so a new entry has to justify itself.
 */
const KNOWN_CALL_SITES: Record<string, string> = {
  'ai-provider.ts': 'the seam itself',
  'ai-runtime.ts': 'the chain that drives the seam',
  'ai-failover.ts': 'the failover loop the chain runs — its callers bring the prompt',
  'ai-json.ts': 'the parse-and-retry wrapper over the seam — its callers bring the prompt',
  'classifier.ts': 'buildClassifyPrompt',
  'classifier-prefilter.ts': 'buildPrefilterPrompt',
  'jobs/posting-extract.ts': 'buildExtractPrompt',
  'resume/brief.ts': 'buildBriefPrompt',
  'resume/match.ts': 'buildMatchPrompt',
  'resume/rewrite.ts': 'buildRewritePrompt',
  'resume/suggestions.ts': 'buildSuggestionsPrompt',
  'resume/scan.ts': 'buildScanPrompt',
  'resume/structure.ts': 'buildStructurePrompt',
  'resume/review.ts': 'buildReviewPrompt',
  'resume/cover-letter.ts': 'buildCoverPrompt',
  'verification/verify.ts': 'buildVerifyPrompt',
  'screening/batch.ts': 'buildScreenPrompt',
  'screening/compare.ts': 'buildComparePrompt',
  'claim-review/review.ts': 'buildClaimReviewPrompt',
  'speakapp/debrief.ts': 'buildSpeakAppDebriefPrompt',
  'interviews/prep.ts': 'buildInterviewPrepPrompt',
  'interviews/rehearsal.ts': 'buildRehearsalPrompt',
  'stories/pack.ts': 'buildStoryPackPrompt',
  'stories/practice.ts': 'buildPracticeTurnPrompt, buildPracticeFeedbackPrompt',
  'linkedin/draft.ts': 'buildLinkedInDraftPrompt',
  'stories/generate.ts': 'buildGenerateStoriesPrompt',
  'stories/hiring-brief.ts': 'buildHiringBriefPrompt',
  'discover/title-suggestions.ts': 'buildTitleSuggestionsPrompt',
  'discover/deep-eval-service.ts': 'buildDeepEvalPrompt',
  'scripts/resume-bench-once.ts': 'bench harness, reuses buildMatchPrompt',
  'scripts/screen-bench-once.ts': 'bench harness, reuses buildScreenPrompt',
  'scripts/debrief-diagnostic-once.ts': 'one-request diagnostic, reuses buildSpeakAppDebriefPrompt through draftSpeakAppDebrief',
  'web/ai-test.ts': 'engine connectivity test — a fixed literal, no outside text',
};

const PROFILE = {
  id: 1,
  name: 'Backend',
  seniority: ['senior'],
  stackRequired: ['php'],
  roleTypes: ['backend'],
  stackNiceToHave: [],
  stackExclude: [],
  countries: ['US'],
  regions: [],
  workplace: ['REMOTE'],
  onsiteCities: [],
  minSalaryUsd: 0,
  notes: '',
} as unknown as Profile;

/* A second search, so the multi-profile builders are fenced under the shape
   they actually run in — one search is the degenerate case, not the contract. */
const PROFILE_2 = { ...PROFILE, id: 7, name: 'QA', stackRequired: ['playwright'] } as Profile;

const RESUME = 'RESUME-NEEDLE';
const DESC = 'POSTING-NEEDLE';
const JOB = { title: 'TITLE-NEEDLE', companyName: 'COMPANY-NEEDLE', location: 'LOC-NEEDLE', description: DESC };
/* Through the schema, the way a stored brief reaches the builders (ADR 0044). */
const BRIEF = resumeMod.BriefSchema.parse({
  role: { posted_title: 'ROLENAME-NEEDLE', family: 'FAMILY-NEEDLE', seniority: null, years_min: null, focus: 'FOCUS-NEEDLE' },
  company: { industry: 'INDUSTRY-NEEDLE', product: null, audience: null, stage: null },
  screening: { reader: 'READER-NEEDLE', scan_for: ['SCANFOR-NEEDLE'], wow: ['WOW-NEEDLE'], dealbreakers: [] },
  requirement_groups: [{ label: 'GROUP-NEEDLE', level: 'must', satisfy: 'any', options: ['BRIEFKW-NEEDLE', 'OTHER-NEEDLE'] }],
  keywords: [{ term: 'BRIEFKW-NEEDLE', priority: 1, requirement: 'must', primary: true, aliases: [], group: 'GROUP-NEEDLE' }],
  gates: ['HURDLE-NEEDLE'],
});
const CLASSIFY_INPUT = { ...JOB, postedAt: new Date('2026-08-31T00:00:00.000Z') };
/* Tier 2: drafted from the posting's brief, edited by the person — still fenced as data. */
const SCREEN_RUBRIC = rubricMod.RubricSchema.parse({
  criteria: [
    { id: 'g1', kind: 'custom', label: 'GATE-NEEDLE', mode: 'gate', weight: 3, source: 'posting', spec: { question: 'GATE-NEEDLE' } },
    { id: 's1', kind: 'skill', label: 'RUBRICKW-NEEDLE !', mode: 'scored', weight: 5, source: 'posting', spec: { terms: [{ term: 'RUBRICKW-NEEDLE', aliases: ['ALIAS-NEEDLE'] }], core: true } },
    { id: 'i1', kind: 'industry', label: 'DOMAIN-NEEDLE', mode: 'scored', weight: 2, source: 'you', spec: { items: ['DOMAIN-NEEDLE'] } },
  ],
});

interface Case {
  build: () => { system: string; user: string };
  /** Untrusted text that must sit inside the named fence. */
  fenced: [label: string, needle: string][];
}

const CASES: Record<string, Case> = {
  buildSpeakAppDebriefPrompt: {
    build: () => speakAppDebriefMod.buildSpeakAppDebriefPrompt('TRANSCRIPT-NEEDLE'),
    fenced: [['INTERVIEW TRANSCRIPT', 'TRANSCRIPT-NEEDLE']],
  },
  buildIntelligencePrompt: {
    build: () => speakAppDebriefMod.buildIntelligencePrompt('TRANSCRIPT-NEEDLE'),
    fenced: [['INTERVIEW TRANSCRIPT', 'TRANSCRIPT-NEEDLE']],
  },
  buildInterviewPrepPrompt: {
    // The posting and the research are external text (fenced). The verified
    // career evidence is the person's own confirmed records: outside the fence (ADR 1048).
    build: () =>
      interviewPrepMod.buildInterviewPrepPrompt({
        jobTitle: 'Backend Engineer',
        companyName: 'Acme',
        posting: 'POSTING-NEEDLE',
        research: [{ id: 1, subject: 'product', statement: 'RESEARCH-NEEDLE' }],
        evidence: [{ id: 7, kind: 'achievement', text: 'EVIDENCE-TEXT', employer: null, role: null }],
      }),
    fenced: [
      ['JOB POSTING', 'POSTING-NEEDLE'],
      ['COMPANY RESEARCH', 'RESEARCH-NEEDLE'],
    ],
  },
  buildRehearsalPrompt: {
    // The question and the candidate's own answer are external text (fenced).
    // The verified career evidence is the person's own confirmed records: outside the fence (ADR 1049).
    build: () =>
      interviewRehearsalMod.buildRehearsalPrompt({
        jobTitle: 'Backend Engineer',
        companyName: 'Acme',
        question: 'QUESTION-NEEDLE',
        answer: 'ANSWER-NEEDLE',
        evidence: [{ id: 7, kind: 'achievement', text: 'EVIDENCE-TEXT', employer: null, role: null }],
      }),
    fenced: [
      ['QUESTION', 'QUESTION-NEEDLE'],
      ['CANDIDATE ANSWER', 'ANSWER-NEEDLE'],
    ],
  },
  buildStoryPackPrompt: {
    // The posting and the research are external text (fenced). The stories and
    // their evidence are the person's own reviewed records, and the interviewer
    // fields and round notes are the person's own words: outside the fence (ADR 1057).
    build: () =>
      storyPackMod.buildStoryPackPrompt({
        jobTitle: 'Backend Engineer',
        companyName: 'Acme',
        roundKind: 'technical',
        audience: 'cto_vp_rnd',
        interviewerName: null,
        interviewerRole: null,
        language: 'en',
        delivery: 'spoken',
        posting: 'POSTING-NEEDLE',
        research: [{ subject: 'product', statement: 'RESEARCH-NEEDLE' }],
        roundNotes: null,
        candidates: [],
        evidence: [],
        hiringBrief: ['need (hypothesis): BRIEF-NEEDLE'],
      }),
    fenced: [
      ['JOB POSTING', 'POSTING-NEEDLE'],
      ['COMPANY RESEARCH', 'RESEARCH-NEEDLE'],
      ['HIRING BRIEF', 'BRIEF-NEEDLE'],
    ],
  },
  buildHiringBriefPrompt: {
    // The posting is external (fenced); the verified evidence is the person's own records (ADR 1059).
    build: () => hiringBriefMod.buildHiringBriefPrompt({ jobTitle: 'Backend Engineer', companyName: 'Acme', language: 'he', posting: 'POSTING-NEEDLE', evidence: [] }),
    fenced: [['JOB POSTING', 'POSTING-NEEDLE']],
  },
  buildPracticeTurnPrompt: {
    // The posting and the transcript (the person's answers, the model's questions) are fenced (ADR 1058).
    build: () => practiceMod.buildPracticeTurnPrompt({ jobTitle: 'Backend Engineer', companyName: 'Acme', roundKind: 'technical', audience: 'cto_vp_rnd', language: 'en', storiesText: '', support: '', focusTerms: [], posting: 'POSTING-NEEDLE' } as const, [{ role: 'candidate', text: 'ANSWER-NEEDLE' }]),
    fenced: [
      ['JOB POSTING', 'POSTING-NEEDLE'],
      ['TRANSCRIPT', 'ANSWER-NEEDLE'],
    ],
  },
  buildPracticeFeedbackPrompt: {
    build: () => practiceMod.buildPracticeFeedbackPrompt({ jobTitle: 'Backend Engineer', companyName: 'Acme', roundKind: 'technical', audience: 'cto_vp_rnd', language: 'en', storiesText: '', support: '', focusTerms: [], posting: 'POSTING-NEEDLE' } as const, [{ role: 'candidate', text: 'ANSWER-NEEDLE' }]),
    fenced: [['TRANSCRIPT', 'ANSWER-NEEDLE']],
  },
  buildLinkedInDraftPrompt: {
    build: () =>
      linkedinDraftMod.buildLinkedInDraftPrompt({
        currentHeadline: 'HEADLINE-NEEDLE',
        currentAbout: 'ABOUT-NEEDLE',
        evidence: [{ id: 7, kind: 'achievement', text: 'EVIDENCE-TEXT', employer: null, role: null }],
      }),
    fenced: [
      ['CURRENT LINKEDIN HEADLINE', 'HEADLINE-NEEDLE'],
      ['CURRENT LINKEDIN ABOUT', 'ABOUT-NEEDLE'],
    ],
  },
  buildGenerateStoriesPrompt: {
    // Career Master items come from user imports/pastes and are fenced as external text.
    // Existing story titles are user-entered data, also fenced.
    build: () =>
      generateMod.buildGenerateStoriesPrompt(
        [{ id: 1, kind: 'achievement', text: 'EVIDENCE-NEEDLE', employer: null, role: null } as Parameters<typeof generateMod.buildGenerateStoriesPrompt>[0][number]],
        ['EXISTING-TITLE-NEEDLE'],
      ),
    fenced: [
      ['CAREER EVIDENCE', 'EVIDENCE-NEEDLE'],
      ['EXISTING STORIES', 'EXISTING-TITLE-NEEDLE'],
    ],
  },
  buildClaimReviewPrompt: {
    // The verified claims are the person's own records: outside the fence, like confirmed facts (ADR 1019).
    build: () => claimReviewMod.buildClaimReviewPrompt({ text: 'LETTER-NEEDLE', resumeText: RESUME, sources: [{ id: 1, texts: ['CLAIM'] }] }),
    fenced: [
      ['DOCUMENT', 'LETTER-NEEDLE'],
      ['RESUME', RESUME],
    ],
  },
  buildClassifyPrompt: {
    build: () => classifierMod.buildClassifyPrompt(CLASSIFY_INPUT, [PROFILE, PROFILE_2]),
    fenced: [
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
      ['JOB POSTING', 'LOC-NEEDLE'],
    ],
  },
  buildPrefilterPrompt: {
    build: () => prefilterMod.buildPrefilterPrompt(CLASSIFY_INPUT, [PROFILE, PROFILE_2]),
    fenced: [
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'LOC-NEEDLE'],
    ],
  },
  buildExtractPrompt: {
    build: () => extractMod.buildExtractPrompt(DESC, 'PAGETITLE-NEEDLE'),
    fenced: [
      ['JOB POSTING', DESC],
      ['PAGE TITLE', 'PAGETITLE-NEEDLE'],
    ],
  },
  buildScanPrompt: {
    build: () => resumeMod.buildScanPrompt(RESUME),
    fenced: [['RESUME', RESUME]],
  },
  buildStructurePrompt: {
    build: () => resumeMod.buildStructurePrompt(RESUME),
    fenced: [['RESUME', RESUME]],
  },
  buildReviewPrompt: {
    build: () =>
      resumeMod.buildReviewPrompt(RESUME, {
        roleTypes: ['ROLETYPE-NEEDLE'],
        // Our own words about the text, so they carry no fence — see the builder.
        atsChecks: ['No email address in the extracted text'],
      }),
    fenced: [
      ['RESUME', RESUME],
      // Tier 2: scanned out of the same untrusted resume.
      ['CLAIMED ROLES', 'ROLETYPE-NEEDLE'],
    ],
  },
  /* A brief suppresses PREVIOUS KEYWORDS (it IS the frame), so the two blocks
     never share a prompt; the fallback path's fence is guarded in
     prompts.test.ts, "the previous keyword frame stays fenced without a brief". */
  buildBriefPrompt: {
    build: () => resumeMod.buildBriefPrompt(JOB),
    fenced: [
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
      ['JOB POSTING', 'LOC-NEEDLE'],
    ],
  },
  buildMatchPrompt: {
    build: () =>
      resumeMod.buildMatchPrompt(RESUME, JOB, 'full', {
        otherResumeSkills: [{ skill: 'ELSEWHERE-NEEDLE', resumeName: 'Old CV' }],
        companySnapshot: 'SNAPSHOT-NEEDLE',
        brief: BRIEF,
      }),
    fenced: [
      ['RESUME', RESUME],
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
      // Tier 2: text of ours that was derived from an untrusted posting.
      ['OTHER RESUME SKILLS', 'ELSEWHERE-NEEDLE'],
      // Tier 2: the verifier's reading of the company, laundered from the web (ADR 0042).
      ['COMPANY CONTEXT', 'SNAPSHOT-NEEDLE'],
      // Tier 2: a model's reading of the same untrusted posting (ADR 0044).
      ['POSTING BRIEF', 'FAMILY-NEEDLE'],
      ['POSTING BRIEF', 'BRIEFKW-NEEDLE'],
      ['POSTING BRIEF', 'SCANFOR-NEEDLE'],
    ],
  },
  buildSuggestionsPrompt: {
    build: () =>
      resumeMod.buildSuggestionsPrompt(RESUME, JOB, {
        summary: 'SUMMARY-NEEDLE',
        alignment: null,
        keywords: [{ term: 'VERDICT-NEEDLE', requirement: 'must', primary: true, status: 'present', where: 'WHERE-NEEDLE' }],
        hardRequirements: [{ requirement: 'GATE-NEEDLE', status: 'unknown' }],
        companySnapshot: 'SNAPSHOT-NEEDLE',
        brief: BRIEF,
      }),
    fenced: [
      ['RESUME', RESUME],
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['POSTING BRIEF', 'READER-NEEDLE'],
      ['POSTING BRIEF', 'WOW-NEEDLE'],
      // Tier 2: the stored verdicts are model output over the untrusted texts.
      ['KEYWORD VERDICTS', 'SUMMARY-NEEDLE'],
      ['KEYWORD VERDICTS', 'VERDICT-NEEDLE'],
      ['KEYWORD VERDICTS', 'WHERE-NEEDLE'],
      ['KEYWORD VERDICTS', 'GATE-NEEDLE'],
      ['COMPANY CONTEXT', 'SNAPSHOT-NEEDLE'],
    ],
  },
  buildRewritePrompt: {
    build: () =>
      resumeMod.buildRewritePrompt(RESUME, JOB, {
        action: {
          section: 'experience',
          where: 'WHERE-NEEDLE',
          what: 'WHAT-NEEDLE',
          why: 'WHY-NEEDLE',
          priority: 'high',
          quote: 'QUOTE-NEEDLE',
          replacement: 'REJECTED-NEEDLE',
          insert_after: null,
        },
        keywords: [{ term: 'VERDICT-NEEDLE', requirement: 'must', primary: true, status: 'present' }],
        brief: BRIEF,
      }),
    fenced: [
      ['RESUME', RESUME],
      ['JOB POSTING', DESC],
      ['POSTING BRIEF', 'READER-NEEDLE'],
      // Tier 2: the action and the verdicts are model output over both texts.
      ['CURRENT SUGGESTION', 'WHERE-NEEDLE'],
      ['CURRENT SUGGESTION', 'QUOTE-NEEDLE'],
      ['CURRENT SUGGESTION', 'REJECTED-NEEDLE'],
      ['KEYWORD VERDICTS', 'VERDICT-NEEDLE'],
    ],
  },
  buildCoverPrompt: {
    build: () =>
      resumeMod.buildCoverPrompt(RESUME, JOB, {
        tone: 'warm',
        match: { summary: 'MATCH-NEEDLE', strengths: [], aligned: [], gaps: [] },
        companySnapshot: 'SNAPSHOT-NEEDLE',
      }),
    fenced: [
      ['RESUME', RESUME],
      ['JOB POSTING', DESC],
      ['MATCH ANALYSIS', 'MATCH-NEEDLE'],
      ['COMPANY FACTS', 'SNAPSHOT-NEEDLE'],
    ],
  },
  buildScreenPrompt: {
    build: () => screenMod.buildScreenPrompt({ rubric: SCREEN_RUBRIC, job: JOB, applicantText: RESUME, number: 7 }),
    fenced: [
      ['APPLICANT RESUME', RESUME],
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
      // Tier 2: drafted from the posting's brief, edited by the person — still fenced as data.
      ['SCREENING RUBRIC', 'GATE-NEEDLE'],
      ['SCREENING RUBRIC', 'RUBRICKW-NEEDLE'],
      ['SCREENING RUBRIC', 'ALIAS-NEEDLE'],
      ['SCREENING RUBRIC', 'DOMAIN-NEEDLE'],
    ],
  },
  buildComparePrompt: {
    build: () =>
      screenMod.buildComparePrompt({
        rubric: SCREEN_RUBRIC,
        job: JOB,
        applicants: [
          { number: 1, text: RESUME },
          { number: 3, text: 'SECOND-NEEDLE' },
        ],
      }),
    fenced: [
      ['APPLICANT 1 RESUME', RESUME],
      ['APPLICANT 3 RESUME', 'SECOND-NEEDLE'],
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
      ['SCREENING RUBRIC', 'GATE-NEEDLE'],
      ['SCREENING RUBRIC', 'RUBRICKW-NEEDLE'],
      ['SCREENING RUBRIC', 'DOMAIN-NEEDLE'],
    ],
  },
  buildVerifyPrompt: {
    build: () => verifyMod.buildVerifyPrompt({ ...JOB, url: 'https://x.example/1', postedAt: new Date(0) }),
    fenced: [
      ['JOB POSTING', DESC],
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', 'COMPANY-NEEDLE'],
    ],
  },
  buildTitleSuggestionsPrompt: {
    build: () =>
      discoverTitleSuggestionsMod.buildTitleSuggestionsPrompt({
        seedRole: 'SEED-NEEDLE',
        careerSummary: 'CAREER-NEEDLE',
      }),
    fenced: [
      ['ROLE SEED', 'SEED-NEEDLE'],
      ['CAREER CONTEXT', 'CAREER-NEEDLE'],
    ],
  },
  buildDeepEvalPrompt: {
    build: () =>
      discoverDeepEvalMod.buildDeepEvalPrompt({
        profile: {
          id: 1,
          countries: ['IL'],
          regions: [],
          cities: [],
          workplace: ['HYBRID'],
          includedTitles: ['VP Product'],
          excludedTerms: [],
          seniority: ['executive'],
          careerSourceId: null,
        },
        listing: {
          id: 101,
          title: 'TITLE-NEEDLE',
          normalizedTitle: 'TITLE-NEEDLE',
          seniority: 'executive',
          primaryLocation: 'Tel Aviv',
          countries: ['IL'],
          regions: [],
          city: 'Tel Aviv',
          workplace: 'HYBRID',
          locationConfidence: 'high',
          department: null,
          descriptionText: DESC,
          contentHash: 'h1',
        },
        deterministicScore: 80,
        deterministicBand: 'strong',
        breakdown: null,
        evidence: {
          items: [],
          claims: [],
          sentCareerItemIds: [],
          sentClaimIds: [],
          evidenceDigest: 'd1',
          evidenceSupportText: '',
        },
        languageName: 'English',
      }),
    fenced: [
      ['JOB POSTING', 'TITLE-NEEDLE'],
      ['JOB POSTING', DESC],
    ],
  },
};

/**
 * The names a file calls the AI seam by: `complete` (the runtime's method,
 * dotted or destructured) and `askForJson`, plus any name the file gave
 * either of them — `askForJson as ask` on import, `{ complete: run }` on
 * destructuring — since those calls read `ask(` and `run(`.
 */
function seamNames(source: string): string[] {
  const renamed = [
    ...source.matchAll(/\baskForJson\s+as\s+([A-Za-z_$][\w$]*)/g),
    ...source.matchAll(/\bcomplete\s*:\s*([A-Za-z_$][\w$]*)\s*[,}]/g),
  ].map((m) => m[1]!);
  return ['complete', 'askForJson', ...renamed];
}

/** Whether the file calls the seam under any of its names. */
function callsSeam(source: string): boolean {
  return seamNames(source).some((name) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(source));
}

function walkSrc(): string[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.includes('.test.'))
    .map((e) => relative(SRC, join(e.parentPath, e.name)).split(sep).join('/'));
}

test('every exported prompt builder has a fence case', () => {
  const found = Object.entries(PROMPT_MODULES).flatMap(([file, mod]) =>
    Object.keys(mod)
      .filter((k) => BUILDER_RE.test(k))
      .map((name) => ({ name, file })),
  );
  const missing = found.filter((b) => !(b.name in CASES));
  assert.deepEqual(
    found.map((b) => b.name).sort(),
    Object.keys(CASES).sort(),
    missing.length > 0
      ? `builder(s) with no fence case: ${missing.map((b) => `${b.name} (${b.file})`).join(', ')}`
      : 'CASES lists a builder that no longer exists',
  );
});

test('every module that exports a prompt builder is on the roster', () => {
  // Read off the source, not off the imports above: a new module with a
  // build*Prompt that nobody added to PROMPT_MODULES used to be invisible
  // to the first test (audit 2026-09-10, AI-5).
  const byFile = new Map<string, string[]>();
  for (const f of walkSrc()) {
    const names = [...readFileSync(join(SRC, f), 'utf8').matchAll(/^export (?:async )?function (build[A-Za-z]*Prompt)\(/gm)].map((m) => m[1]!);
    if (names.length > 0) byFile.set(f, names);
  }
  assert.deepEqual(
    [...byFile.keys()].sort(),
    Object.keys(PROMPT_MODULES).sort(),
    `prompt modules in src and in PROMPT_MODULES differ — add the new one (and its CASES)`,
  );
  for (const [f, names] of byFile) {
    for (const name of names) assert.ok(name in CASES, `${name} (${f}) has no fence case`);
  }
});

test('the call-site reader follows a renamed seam', () => {
  assert.ok(callsSeam('const out = await ai.complete({ role: "classifier" });'));
  assert.ok(callsSeam('const { complete } = runtime;\nawait complete(req);'));
  assert.ok(callsSeam("import { askForJson as ask } from '../ai-json';\nawait ask(runtime, req);"));
  assert.ok(callsSeam('const { complete: run } = runtime;\nawait run(req);'));
  assert.ok(!callsSeam("import { askForJson as ask } from '../ai-json';"), 'an import alone is not a call');
  assert.ok(!callsSeam('const done = { complete: true };\nmarkComplete(done);'), 'a field named complete is not the seam');
});

test('every AI call site is a known one', () => {
  // The pattern reads the call, not the dot, so a destructured `complete`
  // counts; `seamNames` adds the names a file renamed the seam to.
  const callers = walkSrc().filter((f) => callsSeam(readFileSync(join(SRC, f), 'utf8')));
  const unknown = callers.filter((f) => !(f in KNOWN_CALL_SITES));
  assert.deepEqual(
    unknown,
    [],
    `new AI call site(s): ${unknown.join(', ')} — route the prompt through a build*Prompt and register it here`,
  );
});

for (const [name, { build, fenced }] of Object.entries(CASES)) {
  test(`${name}: untrusted text sits inside its fence`, () => {
    const { system, user } = build();
    for (const [label, needle] of fenced) {
      const open = user.indexOf(fenceOpen(label));
      const close = user.indexOf(fenceClose(label), open);
      const at = user.indexOf(needle);
      assert.notEqual(open, -1, `${name}: no "${label}" fence at all`);
      assert.ok(close > open, `${name}: "${label}" fence is never closed`);
      assert.ok(at > open && at < close, `${name}: ${needle} is outside the "${label}" fence`);
    }
    // The directive belongs to the system prompt, where the data cannot argue with it.
    assert.match(system, /SECURITY —/, `${name}: system prompt states no directive`);
    assert.match(system, /BEGIN UNTRUSTED/, `${name}: directive never names the marker pair`);
    assert.ok(!user.includes('SECURITY —'), `${name}: directive leaked into the user prompt`);
  });
}
