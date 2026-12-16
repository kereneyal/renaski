/*
 * Structured follow-ups and attributed feedback (pure, no I/O).
 *
 * The model proposes items; this module keeps only what the transcript
 * carries: every item needs a quote found in the transcript, a speaker is
 * kept only when the quoted line is labelled with it, and a step that depends
 * on someone's review stays conditional. What it cannot prove is marked
 * uncertain, never guessed. The items are written back as plain lines, so the
 * stored round keeps its text columns.
 */
import { SPEAKER_ROLE, normalizeCompanyName, normalizeCurrentEmployer, stripUnspokenTiming, commitmentsIn, reconcileIsoDates, relativeDatesIn, relativeWordsIn, resolveRelativeDates, ungroundedFiguresInContext, unsupportedConcern, verbatimQuotesIn, weekdaysIn, hasSpeakerLabels, unconfirmedAdvancement, isPersonalLifeInference, type InterviewContext } from './grounding';

export type FollowUpConfidence = 'confirmed' | 'conditional' | 'uncertain';
export type SpeakerRole = 'interviewer' | 'candidate' | 'unknown';

export interface FollowUpItem {
  action: string;
  owner?: string;
  expectedDate?: string;
  quote: string;
  confidence: FollowUpConfidence;
  /** Where the code found it, when the transcript rather than the model did: a promise to be in touch, or a stage laid out. Never shown. */
  source?: 'promise' | 'stage';
}

export interface FeedbackItem {
  text: string;
  /** The transcript's own label of the speaker ("Speaker 1"), kept only when the quoted line carries it. */
  speaker?: string;
  speakerRole: SpeakerRole;
  quote: string;
}

const CONDITIONAL = /\b(?:pending|depends?|depending|if\b|subject to|contingent|after (?:the )?(?:review|hiring manager)|review|might|maybe|possibly|tentative|proposed|should|try|tries|trying|hope|hopefully|attempt|probably)\b|בכפוף|תלוי|ייתכן|אולי|אם\s|לאחר\s+(?:ש|בדיקה|סקירה)|מוצע|ננסה|אנסה|אשתדל|מקווה/i;

const asText = (v: unknown, max = 400): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const squash = (s: string): string => s.replace(/״/g, '"').replace(/׳/g, "'").replace(/\s+/g, ' ').trim();

/** The quote as the transcript spells it, or undefined when it is not there. */
export function quoteFound(transcript: string, quote: string): string | undefined {
  const q = squash(quote);
  if (q.length < 4) return undefined;
  return squash(transcript).includes(q) ? q : undefined;
}

const LABEL = /^\s*\[?((?:speaker|דובר(?:ת)?|interviewer|candidate|recruiter|מראיין|מועמד)[^\n:]{0,20}?)\]?\s*[:：]/i;

/** The label of the transcript line that holds the quote, when lines are labelled. */
export function speakerOfQuote(transcript: string, quote: string): string | undefined {
  const q = squash(quote);
  if (!q) return undefined;
  let current: string | undefined;
  for (const line of transcript.split('\n')) {
    const m = LABEL.exec(line);
    if (m) current = m[1]!.trim();
    if (current && squash(line).includes(q)) return current;
  }
  return undefined;
}

function confidenceOf(value: unknown): FollowUpConfidence {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (v === 'confirmed' || v === 'מאושר') return 'confirmed';
  if (v === 'conditional' || v === 'מותנה') return 'conditional';
  return 'uncertain';
}

export function parseFollowUpItems(value: unknown): FollowUpItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: FollowUpItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const action = asText(row.action ?? row.text);
    const quote = asText(row.quote, 600);
    if (!action) continue;
    out.push({
      action,
      ...(asText(row.owner, 80) ? { owner: asText(row.owner, 80) } : {}),
      ...(asText(row.expectedDate ?? row.date, 120) ? { expectedDate: asText(row.expectedDate ?? row.date, 120) } : {}),
      quote,
      confidence: confidenceOf(row.confidence),
    });
    if (out.length === 12) break;
  }
  return out;
}

export function parseFeedbackItems(value: unknown): FeedbackItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: FeedbackItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const text = asText(row.text);
    if (!text) continue;
    const role = asText(row.speakerRole ?? row.role, 20).toLowerCase();
    out.push({
      text,
      ...(asText(row.speaker, 40) ? { speaker: asText(row.speaker, 40) } : {}),
      speakerRole: role === 'interviewer' || role === 'candidate' ? role : 'unknown',
      quote: asText(row.quote, 600),
    });
    if (out.length === 12) break;
  }
  return out;
}

/** Items held to the transcript. Anything unquoted, misdated or advancing without confirmation is dropped or downgraded. */
export function groundFollowUpItems(items: readonly FollowUpItem[], transcript: string, context: InterviewContext): FollowUpItem[] {
  const spoken = weekdaysIn(transcript);
  const kept: FollowUpItem[] = [];
  for (const item of items) {
    const quote = quoteFound(transcript, item.quote);
    if (!quote) continue;
    const action = stripUnspokenTiming(normalizeCurrentEmployer(normalizeCompanyName(reconcileIsoDates(item.action, transcript, context), transcript, context), context), transcript);
    if (ungroundedFiguresInContext(action.replace(/\d{4}-\d{2}-\d{2}/g, ''), transcript).length > 0 || unconfirmedAdvancement(action, transcript)) continue;
    if (unsupportedConcern(action, quote)) continue;
    const dateOk = item.expectedDate && ![...weekdaysIn(item.expectedDate)].some((d) => !spoken.has(d)) && ungroundedFiguresInContext(item.expectedDate, transcript).length === 0;
    // A step the speaker hedged is never "confirmed", whatever the model said.
    const hedged = CONDITIONAL.test(quote) || CONDITIONAL.test(action);
    const confidence: FollowUpConfidence = hedged && item.confidence === 'confirmed' ? 'conditional' : item.confidence;
    kept.push({
      action,
      ...(item.owner ? { owner: item.owner } : {}),
      ...(dateOk ? { expectedDate: resolveRelativeDates(item.expectedDate!, context.interviewDate) } : {}),
      quote,
      confidence,
      ...(item.source && { source: item.source }),
    });
  }
  return kept;
}

/** The most important first: promises to be in touch, then confirmed steps, then proposals, then the uncertain. */
export function prioritizeFollowUps(items: readonly FollowUpItem[]): FollowUpItem[] {
  const rank = (i: FollowUpItem): number => (i.source === 'promise' ? 0 : i.confidence === 'confirmed' ? 1 : i.confidence === 'conditional' ? 2 : 3);
  return items.map((item, at) => ({ item, at })).sort((a, b) => rank(a.item) - rank(b.item) || a.at - b.at).map((x) => x.item);
}

const WORDS: Record<string, Record<FollowUpConfidence, string>> = {
  he: { confirmed: 'מאושר', conditional: 'מותנה', uncertain: 'לא ודאי' },
  en: { confirmed: 'confirmed', conditional: 'conditional', uncertain: 'uncertain' },
};
const clip = (s: string, n = 140): string => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** One line per item, with its status and its quote, in the draft's language. */
export function followUpLines(items: readonly FollowUpItem[], lang: string): string {
  const w = WORDS[lang] ?? WORDS.en!;
  // The action may already say "tomorrow": then only the resolved days are added.
  const when = (i: FollowUpItem): string | undefined => (i.expectedDate && relativeWordsIn(i.action).length > 0 ? i.expectedDate.match(/\d{4}-\d{2}-\d{2}/g)?.join(' / ') : i.expectedDate);
  return items.map((i) => `- ${i.action}${i.owner ? ` — ${i.owner}` : ''}${when(i) ? ` (${when(i)})` : ''} [${w[i.confidence]}]${i.action.includes(i.quote) ? '' : ` "${clip(i.quote)}"`}`).join('\n');
}

const CANDIDATE_ROLE = /\bthe candidate\b|\bcandidate (?:said|noted|replied|responded|felt)\b|(?<![\p{L}])המועמד(?:ת)?(?![\p{L}])/iu;
const SELF_INTRO = /\b(?:i'?m|i am|this is)\s+(?:\w+\s+){0,3}?(?:the\s+|a\s+|an\s+)?(?:recruiter|interviewer|hiring manager|talent (?:partner|acquisition)|sourcer)\b|אני\s+(?:ה)?(?:מגייס|מראיינ)\p{L}*/iu;

/** The label of the speaker who introduces themselves as the recruiter or interviewer, or whose name is on the round. */
export function interviewerLabel(transcript: string, context: InterviewContext): string | undefined {
  const names = (context.interviewers ?? '').split(/[,;&]|\band\b/i).flatMap((n) => n.trim().split(/\s+/)).filter((w) => w.length >= 3);
  let current: string | undefined;
  for (const line of transcript.split('\n')) {
    const m = LABEL.exec(line);
    if (m) current = m[1]!.trim();
    if (!current || !m) continue;
    const body = line.slice(m[0].length);
    const introducesName = /\b(?:my name is|i'?m|this is)\s+(\p{L}+)/iu.exec(body)?.[1];
    if (SELF_INTRO.test(body) || (introducesName && names.some((n) => n.toLowerCase() === introducesName.toLowerCase()))) return current;
  }
  return undefined;
}

const labelsIn = (transcript: string): string[] => [...new Set(transcript.split('\n').flatMap((l) => (LABEL.exec(l)?.[1] ? [LABEL.exec(l)![1]!.trim()] : [])))];

/**
 * Feedback items held to the transcript: quoted, attributed from the label of
 * the quoted line (never from what the model said), free of private-life
 * inference, and with no narrative about "the interviewer" unless the labels
 * prove who that is: otherwise the item keeps its quote and drops the story.
 */
export function groundFeedbackItems(items: readonly FeedbackItem[], transcript: string, context: InterviewContext = {}): FeedbackItem[] {
  const labelled = hasSpeakerLabels(transcript);
  const interviewer = labelled ? interviewerLabel(transcript, context) : undefined;
  const labels = labelled ? labelsIn(transcript) : [];
  const kept: FeedbackItem[] = [];
  for (const item of items) {
    const quote = quoteFound(transcript, item.quote);
    if (!quote) continue;
    if (isPersonalLifeInference(item.text, quote) || ungroundedFiguresInContext(item.text, transcript).length > 0) continue;
    if (unsupportedConcern(item.text, quote)) continue;
    const speaker = labelled ? speakerOfQuote(transcript, quote) : undefined;
    const role: SpeakerRole = speaker && interviewer ? (speaker === interviewer ? 'interviewer' : labels.length === 2 ? 'candidate' : 'unknown') : 'unknown';
    const claimsInterviewer = SPEAKER_ROLE.test(item.text);
    const claimsCandidate = CANDIDATE_ROLE.test(item.text);
    // Narrative about the interviewer that the labels contradict is dropped; one they cannot confirm keeps only the quote.
    if ((claimsInterviewer && role === 'candidate') || (claimsCandidate && role === 'interviewer')) continue;
    const unproven = (claimsInterviewer && role !== 'interviewer') || (claimsCandidate && role !== 'candidate');
    kept.push({ text: unproven ? '' : normalizeCurrentEmployer(normalizeCompanyName(item.text, transcript, context), context), ...(speaker ? { speaker } : {}), speakerRole: role, quote });
  }
  return kept;
}

export function feedbackLines(items: readonly FeedbackItem[], lang: string): string {
  const he = lang === 'he';
  const unknown = he ? 'דובר לא מזוהה' : 'speaker unknown';
  const role = (r: SpeakerRole): string => (r === 'interviewer' ? (he ? 'מראיין' : 'interviewer') : r === 'candidate' ? (he ? 'מועמד' : 'candidate') : '');
  return items
    .map((i) => {
      const tag = i.speaker ? `${i.speaker}${role(i.speakerRole) ? ` — ${role(i.speakerRole)}` : ''}` : unknown;
      if (!i.text) return `- [${tag}] "${clip(i.quote)}"`;
      return `- [${tag}] ${i.text}${i.text.includes(i.quote) ? '' : ` "${clip(i.quote)}"`}`;
    })
    .join('\n');
}

// ── when the model gives no arrays: items built only from what the transcript carries ──

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'will', 'have', 'been', 'are', 'was', 'were', 'not', 'but', 'its', 'you', 'your', 'של', 'את', 'על', 'עם', 'זה', 'כי', 'אם']);
const MIN_QUOTE = 24;
const QUOTE_SPAN = /[“"״«][^“”"״«»]{8,600}[”"״»]/g;
const STATUS_TAG = /\[(?:confirmed|conditional|uncertain|מאושר|מותנה|לא ודאי)\]/gi;
const SIGNAL_TAIL = /\s*\((?=\s*(?:owner|expectedDate|confidence)\s*:).*$/i;
const LABEL_TAG = /^\s*(?:[-•*]\s*)?(?:\[(?:fact|inference|hypothesis|recommendation|עובדה|השערה|המלצה)\]\s*)?/i;
const COMMIT = /\b(?:will|i'll|i will|going to|promise[sd]?)\b|אעביר|אחזור|אתקשר|נחזור|נשלח|אשלח|התחייב/i;

const contentStems = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 4)));

function transcriptSentences(transcript: string): string[] {
  return transcript.split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/^\s*(?:speaker\s*\d+|דובר(?:ת)?\s*\d*)\s*:\s*/i, '').trim()).filter((x) => x.length > 8);
}

const TIMING = /\b(?:contact|get back|follow(?:s|ing)? up|repl(?:y|ies)|respond|call|reach out|update|let (?:you|the candidate) know)\b|חזור|אחזור|אתקשר|התקשר|ליצור קשר|תחזור/i;

/** A line about when someone will get in touch, anchored by the day it names: the sentence that resolves to the same day. */
function timingSentence(raw: string, body: string, sentences: readonly string[], context: InterviewContext): string | undefined {
  if (!TIMING.test(body)) return undefined;
  const named = new Set<string>([...(raw.match(/\d{4}-\d{2}-\d{2}/g) ?? []), ...relativeDatesIn(raw, context.interviewDate)]);
  if (named.size === 0) return undefined;
  return sentences.find((s) => [...relativeDatesIn(s, context.interviewDate)].some((d) => named.has(d)));
}

/** The transcript sentence a line is about: most of its content words must be there. */
function supportingSentence(line: string, sentences: readonly string[]): string | undefined {
  const mine = contentStems(line);
  if (mine.size < 3) return undefined;
  let best: { s: string; score: number; hits: number } | undefined;
  for (const [i, sentence] of sentences.entries()) {
    // A condition the speaker adds in the next breath belongs to the commitment.
    const next = sentences[i + 1];
    const s = next && /^(?:if|unless|once|אם|בכפוף)\b/i.test(next) ? `${sentence} ${next}` : sentence;
    const theirs = contentStems(s);
    let hits = 0;
    for (const w of mine) if (theirs.has(w)) hits++;
    const score = hits / mine.size;
    if (hits >= 3 && score >= 0.5 && (!best || score > best.score)) best = { s, score, hits };
  }
  return best?.s;
}

/**
 * Follow-up lines that are not objects become items only where a quote carries
 * them: a verbatim excerpt the line already quotes, else the transcript
 * sentence that holds most of its words. Owner, date and status come from the
 * code's reading of that sentence, never from text the model typed into the
 * line; a line no sentence supports is dropped.
 */
export function deriveFollowUpItems(text: string, transcript: string, context: InterviewContext): FollowUpItem[] {
  const sentences = transcriptSentences(transcript);
  const out: FollowUpItem[] = [];
  for (const raw of text.split('\n')) {
    const rendered = raw.replace(LABEL_TAG, '').replace(SIGNAL_TAIL, '').trim();
    if (rendered.length < 6) continue;
    // A quotation of a few words proves nothing about a whole follow-up: it must be a real excerpt.
    const quoted = verbatimQuotesIn(rendered, transcript).find((q) => q.length >= MIN_QUOTE);
    // What the line says apart from its quotation and the status tag a rendered line carries.
    const body = (quoted ? rendered.replace(QUOTE_SPAN, ' ') : rendered).replace(STATUS_TAG, ' ').replace(/\s{2,}/g, ' ').trim();
    if (body.length < 6) continue;
    const quote = quoted ?? supportingSentence(body, sentences) ?? timingSentence(raw, body, sentences, context);
    if (!quote) continue;
    const ownerHint = /owner:\s*([^,)]{2,40})/i.exec(raw)?.[1]?.trim();
    const owner = ownerHint && ownerHint.split(/[\/\s]+/).some((w) => w.length >= 3 && (transcript.includes(w) || (context.interviewers ?? '').includes(w))) ? ownerHint : undefined;
    const words = relativeWordsIn(quote);
    const hedged = CONDITIONAL.test(quote) || CONDITIONAL.test(body);
    out.push({
      action: body.slice(0, 400),
      ...(owner ? { owner } : {}),
      ...(words.length > 0 ? { expectedDate: words.join(/[֐-׿]/.test(quote) ? ' או ' : ' or ') } : {}),
      quote: quote.slice(0, 600),
      confidence: hedged ? 'conditional' : COMMIT.test(quote) ? 'confirmed' : 'uncertain',
    });
    if (out.length === 12) break;
  }
  return groundFollowUpItems(out, transcript, context);
}

/** Feedback lines that quote the transcript become items; the speaker is the label of the quoted line, or unknown. */
export function deriveFeedbackItems(text: string, transcript: string, context: InterviewContext = {}): { items: FeedbackItem[]; rest: string } {
  const items: FeedbackItem[] = [];
  const rest: string[] = [];
  for (const raw of text.split('\n')) {
    const body = raw.replace(LABEL_TAG, '').trim();
    if (!body) continue;
    const quote = verbatimQuotesIn(body, transcript)[0];
    const speaker = quote ? speakerOfQuote(transcript, quote) : undefined;
    if (quote) items.push({ text: body.slice(0, 500), ...(speaker ? { speaker } : {}), speakerRole: 'unknown', quote });
    else rest.push(raw);
  }
  return { items: groundFeedbackItems(items, transcript, context), rest: rest.join('\n') };
}

/** Promises to be in touch by a named day, taken from the transcript when the reply does not already carry them. */
export function recallFollowUpItems(transcript: string, context: InterviewContext, existing: readonly FollowUpItem[], lang: string): FollowUpItem[] {
  const interviewer = hasSpeakerLabels(transcript) ? interviewerLabel(transcript, context) : undefined;
  const out: FollowUpItem[] = [];
  for (const c of commitmentsIn(transcript)) {
    const key = c.quote.toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
    if (existing.some((i) => i.quote.toLowerCase().replace(/\s+/g, ' ').includes(key) || (relativeWordsIn(i.quote).join('|') === c.words.join('|') && relativeWordsIn(i.quote).length > 0))) continue;
    const speaker = hasSpeakerLabels(transcript) ? speakerOfQuote(transcript, c.quote) : undefined;
    out.push({
      action: lang === 'he' ? 'הובטחה חזרה' : 'Follow-up promised',
      ...(speaker ? { owner: speaker === interviewer ? `${speaker} (${lang === 'he' ? 'מראיין' : 'interviewer'})` : speaker } : {}),
      expectedDate: c.words.join(lang === 'he' ? ' או ' : ' or '),
      quote: c.quote.slice(0, 600),
      confidence: c.soft ? 'conditional' : 'confirmed',
      source: 'promise',
    });
  }
  return groundFollowUpItems(out, transcript, context);
}

// ── interview stages the transcript lays out ─────────────────────────────

const STAGE_EN = /(?:next step|after that|then|final step|last step|and then|as a final step|the next)[^.!?]{0,60}?(?:(\d+|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|sixty)\s*[- ]?\s*(minutes?|mins?|hours?)\s+)?(interview|call|meeting|conversation)\s+with\s+(?:our\s+|the\s+|actually\s+)*([^,.;!?]{3,70})|you will meet with\s+(?:actually\s+)?(?:our\s+|the\s+)*([^,.;!?]{3,60})/i;
const CASE_EN = /case study[^.!?]{0,80}?(\d+|two|three|four)\s*hours?/i;
const NUM_WORD: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, sixty: 60 };
const STAGE_HE = /(?:פגישה|שיחה|ראיון)\s+(?:של\s+(\d+)\s+דקות\s+)?עם\s+(?:ה-?|ה)?([^,.;!?]{2,50})/;

const normSentence = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').trim();

/** A stage may already be among the items: an item quotes this very sentence, or its action names every distinctive word of the counterpart. */
function stageKnown(counterpart: string, sentence: string, existing: readonly FollowUpItem[]): boolean {
  const mine = normSentence(sentence);
  if (existing.some((i) => { const q = normSentence(i.quote); return q.length >= 20 && (mine.includes(q.slice(0, 30)) || q.includes(mine.slice(0, 30))); })) return true;
  const words = (counterpart.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !GENERIC_STAGE.has(w));
  if (words.length === 0) return true;
  return existing.some((i) => words.every((w) => i.action.toLowerCase().includes(w.slice(0, 5))));
}
const GENERIC_STAGE = new Set(['our', 'the', 'with', 'and', 'who', 'will', 'your', 'main', 'actually', 'interview']);

/**
 * The interview stages the transcript itself lays out ("a 30 minutes interview
 * with our group POM"), whatever the model listed. A stage is a proposal, never
 * a booking: it stays conditional, carries the duration only when the same
 * sentence states it, and is added once per counterpart.
 */
export function recallStageItems(transcript: string, context: InterviewContext, existing: readonly FollowUpItem[], lang: string): FollowUpItem[] {
  const out: FollowUpItem[] = [];
  const known = [...existing];
  for (const sentence of transcriptSentences(transcript)) {
    let counterpart: string | undefined;
    let duration: string | undefined;
    let kind: string | undefined;
    const en = STAGE_EN.exec(sentence);
    if (en) {
      counterpart = (en[4] ?? en[5])?.trim();
      kind = en[3]?.toLowerCase();
      if (en[1]) { const n = NUM_WORD[en[1].toLowerCase()] ?? Number(en[1]); duration = `${n} ${/hour/i.test(en[2] ?? '') ? (lang === 'he' ? 'שעות' : 'h') : (lang === 'he' ? 'דק׳' : 'min')}`; }
    } else {
      const cs = CASE_EN.exec(sentence);
      if (cs) { counterpart = 'case study'; const n = NUM_WORD[cs[1]!.toLowerCase()] ?? Number(cs[1]); duration = `${n} h`; }
      else {
        const he = STAGE_HE.exec(sentence);
        if (he && /[֐-׿]/.test(sentence)) { counterpart = he[2]!.trim(); if (he[1]) duration = `${he[1]} דק׳`; }
      }
    }
    if (!counterpart || counterpart.length < 3 || stageKnown(counterpart, sentence, known)) continue;
    const item: FollowUpItem = {
      action: `${lang === 'he' ? 'שלב מוצע' : 'Proposed stage'}: ${counterpart.replace(/^(?:our|the)\s+/i, '')}${kind && kind !== 'interview' ? ` ${kind}` : ''}${duration ? ` (${duration})` : ''}`,
      quote: sentence.slice(0, 600),
      confidence: 'conditional',
      source: 'stage',
    };
    out.push(item);
    known.push(item);
    if (out.length === 6) break;
  }
  return groundFollowUpItems(out, transcript, context);
}
