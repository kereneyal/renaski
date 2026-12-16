import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiCallRequest, AiCallResult } from '../ai-runtime';
import {
  anchoredFactSuggestions,
  anchoredIntelligence,
  anchoredQuote,
  buildSpeakAppDebriefPrompt,
  debriefBudget,
  draftSpeakAppDebrief,
  isExcludedCareerFact,
  matchExistingAchievement,
  normalizeInsightLabel,
  normalizeRiskCategory,
  parseSpeakAppDebrief,
  type InterviewIntelligenceBrief,
} from './debrief';

test('debrief prompt fences the transcript and asks for supported sections only', () => {
  const prompt = buildSpeakAppDebriefPrompt('TRANSCRIPT-NEEDLE');
  assert.match(prompt.system, /UNTRUSTED INPUT/);
  assert.match(prompt.system, /exact verbatim excerpt/);
  assert.match(prompt.user, /BEGIN UNTRUSTED INTERVIEW TRANSCRIPT/);
  assert.match(prompt.user, /TRANSCRIPT-NEEDLE/);
});

test('debrief reply is schema checked and trimmed', () => {
  const parsed = parseSpeakAppDebrief('{"overview":"  Discussed scope. ","questionsAsked":"Why now?","feedback":"","followUps":"Send deck","factSuggestions":[{"type":"achievement","text":"Led a migration","quote":"I led the migration"}]}');
  assert.deepEqual(parsed, { ok: true, data: { overview: 'Discussed scope.', questionsAsked: 'Why now?', feedback: '', followUps: 'Send deck', terms: '', factSuggestions: [{ type: 'achievement', text: 'Led a migration', quote: 'I led the migration' }] } });
  assert.equal(parseSpeakAppDebrief('{"overview":7}').ok, true, 'a number is read as its text');
  assert.equal(parseSpeakAppDebrief('[1]').ok, false);
});

test('fact suggestions are kept only when their exact evidence quote is in the transcript', () => {
  const transcript = 'Interviewer: tell me more. Candidate: I led the payment migration.';
  assert.deepEqual(anchoredFactSuggestions(transcript, [
    { type: 'achievement', text: 'Led a payment migration', quote: 'I led the payment migration.' },
    { type: 'skill', text: 'Built Kafka systems', quote: 'I built Kafka systems.' },
  ]), [{ type: 'achievement', text: 'Led a payment migration', quote: 'I led the payment migration.' }]);
});

test('generated debrief stays transient and carries the answering model', async () => {
  const result = await draftSpeakAppDebrief('hello', {
    complete: async () => ({ text: '{"overview":"Call","questionsAsked":"","feedback":"","followUps":"","factSuggestions":[]}', providerId: 'claude_code', model: 'test-model', viaFallback: false, ledgerIds: [] }),
    unparsed: async () => {},
  });
  assert.equal(result.ok && result.debrief.overview, 'Call');
  assert.equal(result.ok && result.debrief.model, 'test-model');
});

/** A runtime that answers from a script; null = no engine answered. */
function scripted(replies: (string | null)[]) {
  const calls: AiCallRequest[] = [];
  return {
    calls,
    complete: async (req: AiCallRequest): Promise<AiCallResult | null> => {
      calls.push(req);
      const text = replies[calls.length - 1] ?? null;
      return text === null ? null : { text, providerId: 'claude_code', model: 'm', viaFallback: false, ledgerIds: [] };
    },
    unparsed: async () => {},
  };
}

// The shapes the live replies came back in: valid JSON that the old schema refused.
test('a section written as a list is joined into lines, not refused', () => {
  const parsed = parseSpeakAppDebrief('```json\n{"overview":"Payments","questionsAsked":["Why payments?","- Tell me about fraud"],"feedback":{"tone":"Positive about the chargeback work"},"followUps":null,"factSuggestions":[]}\n```');
  assert.ok(parsed.ok);
  assert.equal(parsed.data.questionsAsked, '- Why payments?\n- Tell me about fraud');
  assert.equal(parsed.data.feedback, '- Positive about the chargeback work');
  assert.equal(parsed.data.followUps, '');
});

test('a section over the cap is cut at a line, and a fact of another type is kept as other', () => {
  const long = Array.from({ length: 300 }, (_, i) => `- point ${i} about the payment platform`).join('\n');
  const facts = [
    { type: 'Skill', text: 'Fraud models', quote: 'I built fraud models' },
    { type: 'leadership', text: 'Led ten people', quote: 'I led ten people' },
    { type: 'skill', text: '', quote: 'empty text is dropped alone' },
    'not an object',
    ...Array.from({ length: 20 }, (_, i) => ({ type: 'project', text: `Project ${i}`, quote: `project ${i}` })),
  ];
  const parsed = parseSpeakAppDebrief(JSON.stringify({ overview: long, questionsAsked: '', feedback: '', followUps: '', factSuggestions: facts }));
  assert.ok(parsed.ok);
  assert.ok(parsed.data.overview.length <= 4_000);
  assert.ok(parsed.data.overview.endsWith('platform'));
  assert.equal(parsed.data.factSuggestions.length, 12);
  assert.deepEqual(parsed.data.factSuggestions.slice(0, 2).map((f) => f.type), ['skill', 'other']);
});

test('a Hebrew reply with bare abbreviation quotes and raw line breaks is read', () => {
  const reply = '{"overview":"- דיברנו על מערכת הסליקה\n- המנכ"ל הצטרף לשיחה","questionsAsked":"- למה תשלומים?","feedback":"","followUps":"- לשלוח דו"ח עד יום ה׳","factSuggestions":[{"type":"achievement","text":"הוביל צוות","quote":"הובלתי צוות של עשרה"}]}';
  const parsed = parseSpeakAppDebrief(reply);
  assert.ok(parsed.ok);
  assert.match(parsed.data.overview, /המנכ"ל/);
  assert.match(parsed.data.followUps, /דו"ח/);
});

test('an unreadable section names the field and none of its text', () => {
  const parsed = parseSpeakAppDebrief('{"overview":"x","questionsAsked":"y","feedback":"z","followUps":[[["SECRET"]]],"factSuggestions":[]}');
  assert.ok(parsed.ok, 'nested arrays still read as lines');
  const bad = parseSpeakAppDebrief('{"overview":"x","questionsAsked":"y","feedback":"z","followUps":"w","factSuggestions":[]');
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.cutOff, true);
  const notObject = parseSpeakAppDebrief('["SECRET"]');
  assert.equal(notObject.ok, false);
});

test('the answer budget follows the transcript script', () => {
  const english = debriefBudget('Interviewer: tell me about payments. Candidate: I built a chargeback system.');
  const hebrew = debriefBudget('מראיין: ספר לי על תשלומים. מועמד: בניתי מערכת להחזרי חיובים עם Stripe ו-Adyen.');
  assert.equal(hebrew.maxTokens, english.maxTokens * 2);
  assert.ok(hebrew.timeoutMs > english.timeoutMs);
});

test('a long Hebrew transcript is sent whole, with the doubled budget, and drafts', async () => {
  const line = 'מועמד: בניתי מערכת אוטומציה להחזרי חיובים שצמצמה צוות של עשרה אנשים לאדם אחד.\nמראיין: איך מדדתם הונאות?\n';
  const transcript = line.repeat(400);
  const ai = scripted(['{"overview":"- אוטומציה","questionsAsked":"- איך מדדתם הונאות?","feedback":"","followUps":"","factSuggestions":[{"type":"achievement","text":"צמצום צוות","quote":"שצמצמה צוות של עשרה אנשים לאדם אחד"},{"type":"skill","text":"invented","quote":"not in the transcript"}]}']);
  const result = await draftSpeakAppDebrief(transcript, ai);
  assert.ok(result.ok);
  assert.equal(result.debrief.factSuggestions.length, 1);
  assert.equal(ai.calls[0]!.maxTokens, debriefBudget(transcript).maxTokens);
  assert.ok(ai.calls[0]!.user.includes(transcript.trim().slice(-40)));
});

test('a failed draft says why: no engine, unreadable twice, or cut off', async () => {
  assert.deepEqual(await draftSpeakAppDebrief('t', scripted([null])), { ok: false, reason: 'no-engine', tried: [] });
  assert.deepEqual(await draftSpeakAppDebrief('t', scripted(['no json', 'still none'])), { ok: false, reason: 'unreadable', tried: [] });
  assert.deepEqual(await draftSpeakAppDebrief('t', scripted(['{"overview":"cut'])), { ok: false, reason: 'cut-off', tried: [] });
});

test('the prompt names the transcript language for the debrief and asks for quotes as said', () => {
  const he = buildSpeakAppDebriefPrompt('מראיינת: ספר על עצמך. מועמד: עבדתי שש שנים כמהנדס QA.');
  assert.match(he.system, /in Hebrew, the language most of the transcript is in/);
  assert.match(he.user, /Write the debrief in Hebrew/);
  assert.match(he.system, /never translate, correct or paraphrase a quote/);
  const en = buildSpeakAppDebriefPrompt('Interviewer: tell me about the work you have done with the team and the tests.');
  assert.match(en.user, /Write the debrief in English/);
  const mixed = buildSpeakAppDebriefPrompt(`${'מועמד: עבדתי שש שנים כמהנדס בדיקות בחברה גדולה. '.repeat(5)}Interviewer: thanks.`);
  assert.match(mixed.user, /Write the debrief in Hebrew/);
});

test('a quote is kept verbatim as the transcript has it, whichever Hebrew quote mark the model wrote', () => {
  const transcript = 'מועמד: הצגתי דו"ח שבועי למנכ"ל. מועמד: שירתתי בצה׳ל.';
  const kept = anchoredFactSuggestions(transcript, [
    { type: 'experience', text: 'דיווח למנכ״ל', quote: 'הצגתי דו״ח שבועי למנכ״ל' },
    { type: 'experience', text: 'שירות', quote: "שירתתי בצה'ל" },
    { type: 'experience', text: 'Reported weekly', quote: 'I reported weekly' },
  ]);
  assert.deepEqual(kept.map((fact) => fact.quote), ['הצגתי דו"ח שבועי למנכ"ל', 'שירתתי בצה׳ל']);
  assert.ok(kept.every((fact) => transcript.includes(fact.quote)));
});

test('anchoredQuote matches exact substring and handles missing quotes', () => {
  assert.equal(anchoredQuote('hello world of distributed systems', 'distributed systems'), 'distributed systems');
  assert.equal(anchoredQuote('hello world', 'missing text'), undefined);
  assert.equal(anchoredQuote('hello world', ''), undefined);
});

test('normalizeInsightLabel maps confidence variants and defaults safely to inference', () => {
  assert.equal(normalizeInsightLabel('fact'), 'fact');
  assert.equal(normalizeInsightLabel('עובדה'), 'fact');
  assert.equal(normalizeInsightLabel('fait'), 'fact');
  assert.equal(normalizeInsightLabel('hypothesis'), 'hypothesis');
  assert.equal(normalizeInsightLabel('השערה'), 'hypothesis');
  assert.equal(normalizeInsightLabel('hipótesis'), 'hypothesis');
  assert.equal(normalizeInsightLabel('inference'), 'inference');
  assert.equal(normalizeInsightLabel('unknown'), 'inference');
  assert.equal(normalizeInsightLabel(null), 'inference');
});

test('normalizeRiskCategory parses standard and localized categories', () => {
  assert.equal(normalizeRiskCategory('experience_relevance'), 'experience_relevance');
  assert.equal(normalizeRiskCategory('experience relevance'), 'experience_relevance');
  assert.equal(normalizeRiskCategory('seniority'), 'seniority');
  assert.equal(normalizeRiskCategory('motivation'), 'motivation');
  assert.equal(normalizeRiskCategory('domain_gap'), 'domain_gap');
  assert.equal(normalizeRiskCategory('communication'), 'communication');
  assert.equal(normalizeRiskCategory('other_category'), 'other');
});

test('isExcludedCareerFact strictly filters out salary, equity, and personal sensitive details', () => {
  assert.equal(isExcludedCareerFact('Earned $180,000 base salary with 20% bonus'), true);
  assert.equal(isExcludedCareerFact('Negotiated 0.5% equity options with 4-year vesting'), true);
  assert.equal(isExcludedCareerFact('Current compensation is ₪45,000 per month'), true);
  assert.equal(isExcludedCareerFact('Married with two young children'), true);
  assert.equal(isExcludedCareerFact('Requires US H1B visa sponsorship'), true);
  assert.equal(isExcludedCareerFact('Led migration of payment gateway to AWS ECS', 'Salary was discussed separately'), true);

  // Legitimate accomplishments must not be filtered
  assert.equal(isExcludedCareerFact('Reduced p99 database latency by 45% using Redis caching'), false);
  assert.equal(isExcludedCareerFact('Managed a team of 7 software engineers across frontend and backend'), false);
  assert.equal(isExcludedCareerFact('הוביל פרויקט מיגרציה של מסד נתונים ללא השבתה'), false);
});

test('matchExistingAchievement detects overlap and proposes enrichment instead of duplicates', () => {
  const existingFacts = [
    'Scaled Redis and PostgreSQL cluster handling 30k req/sec',
    'Led migration of monolithic Ruby backend to Go microservices',
  ];

  // Enrichment: expands on Redis/PostgreSQL clustering with new metric
  const enriched = matchExistingAchievement(
    'Optimized PostgreSQL cluster to 50k req/sec with PgBouncer connection pooling',
    existingFacts,
  );
  assert.equal(enriched.isEnrichment, true);
  assert.equal(enriched.existingMatchText, 'Scaled Redis and PostgreSQL cluster handling 30k req/sec');

  // Novel accomplishment: no existing match
  const novel = matchExistingAchievement(
    'Architected automated CI/CD pipeline using GitHub Actions reducing build time by 60%',
    existingFacts,
  );
  assert.equal(novel.isEnrichment, false);
  assert.equal(novel.existingMatchText, undefined);
});

test('anchoredIntelligence grounds insights and rejects unsupported claims instead of converting unbacked facts to inferences', () => {
  const transcript =
    'Interviewer: How did you handle high write traffic? Candidate: We partitioned our Kafka topics by merchant ID and achieved 45,000 events per second.';

  const ungroundedIntel: InterviewIntelligenceBrief = {
    recruiterSignals: [
      {
        topic: 'System architecture at scale',
        evaluationFocus: 'Assessing experience with event-driven distributed streaming',
        label: 'fact',
        quote: 'How did you handle high write traffic?',
      },
      {
        topic: 'Team leadership',
        evaluationFocus: 'Checking management style',
        label: 'fact',
        quote: 'Interviewer never asked this question',
      },
    ],
    performance: {
      strengths: [
        {
          text: 'Clear technical explanation of Kafka partitioning',
          label: 'fact',
          quote: 'We partitioned our Kafka topics by merchant ID',
        },
      ],
      weakExplanations: [],
      unsupportedClaims: [
        {
          text: 'Did not explain database failure modes',
          label: 'inference',
        },
      ],
      missedOpportunities: [],
    },
    hiringRisks: [
      {
        category: 'domain_gap',
        concern: 'Candidate lacks fintech ledger audit experience',
        label: 'fact',
        quote: 'Hallucinated interviewer concern not in transcript',
      },
    ],
    nextRoundPrep: {
      recommendations: [
        {
          text: 'Prepare deeper explanation of Kafka failure handling',
          label: 'inference',
        },
      ],
      likelyQuestions: ['What happens if a Kafka partition consumer lags?'],
      recommendedStories: [
        {
          topic: 'High-throughput Kafka streaming',
          why: 'Demonstrates deep domain knowledge relevant to the role',
          existingEvidenceMatch: 'Led backend event streaming',
        },
      ],
      specificImprovements: ['Slow down when explaining metric numbers'],
    },
  };

  const grounded = anchoredIntelligence(transcript, ungroundedIntel)!;
  assert.ok(grounded);

  // Grounded quote kept as fact
  assert.equal(grounded.recruiterSignals.length, 1);
  assert.equal(grounded.recruiterSignals[0]!.label, 'fact');
  assert.equal(grounded.recruiterSignals[0]!.quote, 'How did you handle high write traffic?');

  // Ungrounded fact recruiter signal rejected (not converted to plausible inference)
  assert.ok(grounded.recruiterSignals.every((s) => s.topic !== 'Team leadership'));

  // Performance strength verified
  assert.equal(grounded.performance.strengths[0]!.label, 'fact');
  assert.equal(grounded.performance.strengths[0]!.quote, 'We partitioned our Kafka topics by merchant ID');

  // Hiring risk ungrounded quote rejected (not converted to plausible inference)
  assert.equal(grounded.hiringRisks.length, 0);

  // Next round prep recommendations preserved
  assert.equal(grounded.nextRoundPrep.likelyQuestions.length, 1);
  assert.equal(grounded.nextRoundPrep.recommendedStories.length, 1);
});

test('parseSpeakAppDebrief parses complete interview intelligence brief and enriches facts', () => {
  const existingFacts = ['Maintained AWS infrastructure with Terraform'];
  const jsonPayload = JSON.stringify({
    overview: '- Discussed distributed systems and career background',
    questionsAsked: '- How do you monitor cloud systems?',
    feedback: '- Liked the Terraform modular design',
    followUps: '- Send open-source project links',
    factSuggestions: [
      {
        type: 'achievement',
        text: 'Automated AWS multi-region Terraform modules cutting deploy time by 50%',
        quote: 'I automated AWS multi-region Terraform modules',
      },
      {
        type: 'achievement',
        text: 'Compensation of $160,000 base',
        quote: 'I made $160,000 base',
      },
    ],
    intelligence: {
      recruiterSignals: [
        {
          topic: 'Cloud observability',
          evaluationFocus: 'Assessing proactive monitoring vs reactive triage',
          label: 'inference',
          quote: 'How do you monitor cloud systems?',
        },
      ],
      performance: {
        strengths: [
          {
            text: 'Specific metric on Terraform deployment velocity',
            label: 'fact',
            quote: 'cutting deploy time by 50%',
          },
        ],
        weakExplanations: [
          {
            text: 'Vague response on cost optimization methodology',
            label: 'inference',
          },
        ],
        unsupportedClaims: [
          {
            text: 'Claimed zero outage record without post-mortem data',
            label: 'hypothesis',
          },
        ],
        missedOpportunities: [
          {
            text: 'Did not mention experience with Kubernetes operators',
            label: 'inference',
          },
        ],
      },
      hiringRisks: [
        {
          category: 'experience_relevance',
          concern: 'Has primarily worked with AWS rather than GCP/Azure',
          label: 'inference',
        },
      ],
      nextRoundPrep: {
        recommendations: [
          {
            text: 'Structure cloud cost answers around FinOps principles',
            label: 'inference',
          },
        ],
        likelyQuestions: ['How do you manage cross-cloud multi-region disaster recovery?'],
        recommendedStories: [
          {
            topic: 'Terraform AWS multi-region rollout',
            why: 'Directly answers team scaling requirements',
            existingEvidenceMatch: 'Maintained AWS infrastructure with Terraform',
          },
        ],
        specificImprovements: ['Provide concrete SLO/SLA numbers instead of general terms'],
      },
    },
  });

  const parsed = parseSpeakAppDebrief(jsonPayload, existingFacts);
  assert.ok(parsed.ok);
  assert.equal(parsed.data.overview, '- Discussed distributed systems and career background');

  // Fact suggestions: salary excluded, terraform fact marked as enrichment
  assert.equal(parsed.data.factSuggestions.length, 1);
  assert.equal(parsed.data.factSuggestions[0]!.isEnrichment, true);
  assert.equal(parsed.data.factSuggestions[0]!.existingMatchText, 'Maintained AWS infrastructure with Terraform');

  // Intelligence brief parsed
  const intel = parsed.data.intelligence;
  assert.ok(intel);
  assert.equal(intel.recruiterSignals.length, 1);
  assert.equal(intel.recruiterSignals[0]!.topic, 'Cloud observability');
  assert.equal(intel.performance.strengths.length, 1);
  assert.equal(intel.performance.weakExplanations.length, 1);
  assert.equal(intel.performance.unsupportedClaims.length, 1);
  assert.equal(intel.performance.missedOpportunities.length, 1);
  assert.equal(intel.hiringRisks.length, 1);
  assert.equal(intel.hiringRisks[0]!.category, 'experience_relevance');
  assert.equal(intel.nextRoundPrep.recommendations.length, 1);
  assert.equal(intel.nextRoundPrep.likelyQuestions.length, 1);
  assert.equal(intel.nextRoundPrep.recommendedStories[0]!.existingEvidenceMatch, 'Maintained AWS infrastructure with Terraform');
});

test('end-to-end draftSpeakAppDebrief with realistic bilingual synthetic HR interview', async () => {
  const transcript = [
    'מראיינת (דנה): היי דני, שמחה לדבר איתך. נשמח לשמוע על הניסיון שלך בהובלת צוותי פיתוח Backend.',
    'מועמד (דני): תודה דנה. בשלוש השנים האחרונות הובלתי צוות של שמונה מהנדסי Backend, ושדרגנו את מערכת הסליקה לעמידה ב-10,000 בקשות בשנייה.',
    'מראיינת: נשמע מרשים. איך התמודדתם עם כשלים בספקי סליקה חיצוניים?',
    'מועמד: הטמענו Circuit Breaker עם failover אוטומטי בין Stripe ל-Adyen, מה שצמצם את אובדן העסקאות באפס תקלות משמעותיות.',
    'מראיינת: מה ציפיות השכר שלך?',
    'מועמד: אני מכוון לאזור ה-45,000 ש"ח לחודש עם אופציות.',
    'מראיינת: תודה. השלב הבא הוא ראיון ארכיטקטורה מעמיק עם ה-CTO שלנו.',
  ].join('\n');

  const simulatedAiReply = JSON.stringify({
    overview: '- שיחת היכרות טלפונית על רקע מקצועי והובלת צוות Backend\n- סקירת מערכת הסליקה ו-Circuit Breaker\n- דיון קצר על ציפיות ותיאום שלב הבא',
    questionsAsked: '- נשמח לשמוע על הניסיון שלך בהובלת צוותי פיתוח Backend\n- איך התמודדתם עם כשלים בספקי סליקה חיצוניים?\n- מה ציפיות השכר שלך?',
    feedback: '- התרשמות חיובית מביצועי מערכת הסליקה ומנגנון ה-Circuit Breaker',
    followUps: '- ראיון ארכיטקטורה מעמיק עם ה-CTO',
    factSuggestions: [
      {
        type: 'achievement',
        text: 'הובלת צוות של 8 מהנדסי Backend ושדרוג מערכת סליקה ל-10,000 בקשות בשנייה',
        quote: 'בשלוש השנים האחרונות הובלתי צוות של שמונה מהנדסי Backend, ושדרגנו את מערכת הסליקה לעמידה ב-10,000 בקשות בשנייה',
      },
      {
        type: 'achievement',
        text: 'הטמעת Circuit Breaker עם failover אוטומטי בין Stripe ל-Adyen',
        quote: 'הטמענו Circuit Breaker עם failover אוטומטי בין Stripe ל-Adyen',
      },
      {
        type: 'achievement',
        text: 'ציפיות שכר של 45,000 ש"ח לחודש עם אופציות',
        quote: 'אני מכוון לאזור ה-45,000 ש"ח לחודש עם אופציות',
      },
    ],
    intelligence: {
      recruiterSignals: [
        {
          topic: 'עמידות מערכות ותכנון כשלים',
          evaluationFocus: 'בחינת יכולת הנדסית להתמודד עם שגיאות בספקים חיצוניים ללא השבתת שירות',
          label: 'fact',
          quote: 'איך התמודדתם עם כשלים בספקי סליקה חיצוניים?',
        },
        {
          topic: 'התאמת בכירות לתפקיד',
          evaluationFocus: 'התמקדות בהובלת אנשים מול Hands-on ארכיטקטורה',
          label: 'inference',
        },
      ],
      performance: {
        strengths: [
          {
            text: 'תשובה ממוקדת ומבוססת מדדים כמותיים על עומסי מערכת הסליקה',
            label: 'fact',
            quote: 'הטמענו Circuit Breaker עם failover אוטומטי בין Stripe ל-Adyen',
          },
        ],
        weakExplanations: [],
        unsupportedClaims: [],
        missedOpportunities: [
          {
            text: 'לא פורטו מתודולוגיות חניכה וניהול משימות ששימשו מול הצוות',
            label: 'inference',
          },
        ],
      },
      hiringRisks: [
        {
          category: 'seniority',
          concern: 'ה-CTO ירצה לוודא עומק טכני אישי ולא רק ניהול צוות',
          label: 'hypothesis',
        },
      ],
      nextRoundPrep: {
        recommendations: [
          {
            text: 'להכין דיאגרמת ארכיטקטורה מפורטת של מנגנון ה-Circuit Breaker לקראת שיחת ה-CTO',
            label: 'inference',
          },
        ],
        likelyQuestions: [
          'כיצד מנוהל State במקרה של ניתוק רשת חלקי מול Adyen?',
          'מהם ה-SLO וה-SLI שנקבעו לזמני תגובה בסליקה?',
        ],
        recommendedStories: [
          {
            topic: 'התמודדות עם משבר נפילת שרת סליקה',
            why: 'מדגים חשיבה עמוקה תחת לחץ ומנהיגות טכנולוגית',
            existingEvidenceMatch: 'הובלת צוות פיתוח',
          },
        ],
        specificImprovements: ['להדגיש החלטות ארכיטקטורה שקיבלת באופן אישי'],
      },
    },
  });

  const existingFacts = ['הובלת צוות פיתוח בחברת פינטק'];
  const scriptedAi = scripted([simulatedAiReply]);

  const result = await draftSpeakAppDebrief(
    transcript,
    scriptedAi,
    { jobId: 42 },
    {
      jobTitle: 'Senior Backend Tech Lead',
      existingFacts,
    },
  );

  assert.ok(result.ok);
  const debrief = result.debrief;

  // Overview, questions, feedback, follow-ups
  assert.match(debrief.overview, /מערכת הסליקה/);
  assert.match(debrief.questionsAsked, /איך התמודדתם עם כשלים/);
  assert.match(debrief.followUps, /ראיון ארכיטקטורה מעמיק/);

  // Salary fact must be excluded from suggestions
  assert.equal(debrief.factSuggestions.length, 2);
  assert.ok(debrief.factSuggestions.every((f) => !f.text.includes('45,000')));

  // First fact detected as enrichment of existing team lead fact
  assert.equal(debrief.factSuggestions[0]!.isEnrichment, true);
  assert.equal(debrief.factSuggestions[0]!.existingMatchText, 'הובלת צוות פיתוח בחברת פינטק');

  // Exact transcript quote anchored
  assert.ok(transcript.includes(debrief.factSuggestions[0]!.quote));
  assert.ok(transcript.includes(debrief.factSuggestions[1]!.quote));

  // Intelligence brief
  const intel = debrief.intelligence;
  assert.ok(intel);
  assert.equal(intel.recruiterSignals.length, 2);
  assert.equal(intel.recruiterSignals[0]!.label, 'fact');
  assert.equal(intel.recruiterSignals[0]!.quote, 'איך התמודדתם עם כשלים בספקי סליקה חיצוניים?');

  assert.equal(intel.performance.strengths[0]!.label, 'fact');
  assert.equal(intel.hiringRisks[0]!.category, 'seniority');
  assert.equal(intel.nextRoundPrep.likelyQuestions.length, 2);
  assert.equal(intel.nextRoundPrep.recommendedStories.length, 1);
});

test('matchExistingAchievement prevents incorrect employer cross-matching (e.g. MCP at Brightpay vs Acme Payments API)', () => {
  const existingFacts = [
    {
      text: 'Developed Acme Payments API and exception workflow automation',
      employer: 'Acme Payments',
      role: 'Head of Payments',
    },
    {
      text: 'Automated Chargeback & Dispute Management API at Harbor Systems',
      employer: 'Harbor Systems',
      role: 'Director of Product',
    },
  ];

  // Case 1: Candidate mentions an MCP tool built at Brightpay
  const brightpayFact = 'בניתי את ה-MCP הראשון של Brightpay שנתן אפשרות ללקוחות וטריידרים לנהל נתונים';
  const brightpayQuote = 'בניתי MCP ראשון של החברה שנתנה אפשרות ללקוחות, לטריידרים ב-Brightpay לנהל נתונים';
  const matchResult = matchExistingAchievement(brightpayFact, existingFacts, brightpayQuote);

  // Must NOT match Acme Payments or Harbor Systems
  assert.equal(matchResult.isEnrichment, false);
  assert.equal(matchResult.isDuplicate, false);
  assert.equal(matchResult.existingMatchText, undefined);

  // Case 2: When an existing Brightpay achievement is present, it matches correctly
  const existingWithBrightpay = [
    ...existingFacts,
    {
      text: 'Led development of internal trader tooling and Model Context Protocol integrations',
      employer: 'Brightpay',
      role: 'Director of Engineering',
    },
  ];
  const matchBrightpayResult = matchExistingAchievement(brightpayFact, existingWithBrightpay, brightpayQuote);
  assert.equal(matchBrightpayResult.isEnrichment, true);
  assert.equal(matchBrightpayResult.existingMatchText, 'Led development of internal trader tooling and Model Context Protocol integrations');
});

test('matchExistingAchievement prevents incompatible technical entity cross-matching (e.g. product org vs payment orchestration)', () => {
  const existingFacts = [
    {
      text: 'Improved Payment Acceptance from 70% to 88% | Smart Routing & Payment Orchestration',
      employer: 'Harbor Systems',
    },
    {
      text: 'Built product management organization from scratch, hiring and scaling from 3 to 14 managers',
      employer: 'Harbor Systems',
    },
  ];

  // Fact describing scaling the product organization
  const orgFact = 'הקמתי את כל ה-product org מאפס כולל 4 צוותי פיתוח ו-14 מנהלים';
  const matchResult = matchExistingAchievement(orgFact, existingFacts);

  // Must match the product org achievement, NEVER payment orchestration
  assert.equal(matchResult.isEnrichment, true);
  assert.equal(matchResult.existingMatchText, 'Built product management organization from scratch, hiring and scaling from 3 to 14 managers');
});

test('matchExistingAchievement detects duplicate achievements when metrics and claims match', () => {
  const existingFacts = [
    {
      text: 'Reduced the operational staffing requirement for chargeback/dispute handling from 8 people to 2 (75% reduction)',
      employer: 'Harbor Systems',
    },
  ];

  const candidateFact = 'Automated chargeback recovery, reducing operational staffing from 8 people to 2';
  const matchResult = matchExistingAchievement(candidateFact, existingFacts);

  assert.equal(matchResult.isDuplicate, true);
  assert.equal(matchResult.isEnrichment, false);
  assert.equal(matchResult.existingMatchText, 'Reduced the operational staffing requirement for chargeback/dispute handling from 8 people to 2 (75% reduction)');
});

test('anchoredIntelligence produces top 3 to 5 actionable insights and normalizes recommendation labels', () => {
  const transcript = 'Interviewer: Tell me about your dispute workflow. Candidate: We automated chargeback recovery with PSP APIs.';
  const intel: InterviewIntelligenceBrief = {
    recruiterSignals: [
      {
        topic: 'Dispute recovery automation',
        evaluationFocus: 'Assessing experience with card network dispute handling',
        label: 'inference',
        quote: 'Tell me about your dispute workflow.',
      },
    ],
    performance: {
      strengths: [
        {
          text: 'Demonstrated deep understanding of PSP API reason codes',
          label: 'fact',
          quote: 'We automated chargeback recovery with PSP APIs.',
        },
      ],
      weakExplanations: [],
      unsupportedClaims: [],
      missedOpportunities: [
        {
          text: 'Did not elaborate on dispute win rate percentages against card issuers',
          label: 'inference',
        },
      ],
    },
    hiringRisks: [
      {
        category: 'domain_gap',
        concern: 'May need to refresh modern 2026 scheme rules',
        label: 'hypothesis',
      },
    ],
    nextRoundPrep: {
      recommendations: [
        {
          text: 'Prepare concrete metrics on recovery win rates across Stripe vs Adyen',
          label: 'recommendation',
        },
      ],
      likelyQuestions: ['What is your typical chargeback dispute win rate?'],
      recommendedStories: [
        {
          topic: 'Chargeback automation architecture',
          why: 'Showcases end-to-end API integration and measurable labor savings.',
        },
      ],
      specificImprovements: ['Bring quantified ROI figures for the hiring manager'],
    },
  };

  const anchored = anchoredIntelligence(transcript, intel);
  assert.ok(anchored);
  assert.ok(anchored.topInsights);
  assert.ok(anchored.topInsights.length >= 3 && anchored.topInsights.length <= 5);
  assert.equal(normalizeInsightLabel('recommendation'), 'recommendation');
  assert.equal(normalizeInsightLabel('המלצה'), 'recommendation');
});
