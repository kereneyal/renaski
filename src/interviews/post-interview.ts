/*
 * ADR 1051: a review-first post-interview action center. This module is pure:
 * it only reshapes notes the person already approved and saved. It never calls
 * AI, writes Career Master, sends a message, or invents a claim.
 */

export interface PostInterviewInput {
  linkedToSpeakApp: boolean;
  jobTitle: string;
  companyName: string | null;
  interviewers: string | null;
  questionsAsked: string | null;
  feedback: string | null;
  followUps: string | null;
}

export interface PostInterviewActionCenter {
  ready: boolean;
  thankYouDraft: string;
  improvementPoints: string[];
  hasFollowUps: boolean;
}

const SOURCE_HEADER = /^\s*\[[^\]]*\]\s*$/;
const LEADING_MARKER = /^\s*(?:[-*•·–—]|\d{1,3}[.)]|[a-z][.)])\s+/i;

/** Verbatim approved lines, cleaned only for list display and bounded. */
export function approvedLines(value: string | null | undefined, limit = 6): string[] {
  if (!value) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value.split(/\r?\n/)) {
    if (SOURCE_HEADER.test(raw)) continue;
    const line = raw.replace(LEADING_MARKER, '').trim();
    if (!line) continue;
    const key = line.toLocaleLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line.slice(0, 500).trim());
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Fail closed unless a SpeakApp recording is linked and reviewed notes were
 * saved. The note is deliberately generic: its only specifics are existing
 * job, company and interviewer fields, never inferred transcript facts.
 */
export function postInterviewActionCenter(input: PostInterviewInput): PostInterviewActionCenter {
  const feedback = approvedLines(input.feedback);
  const questions = approvedLines(input.questionsAsked);
  const followUps = approvedLines(input.followUps);
  const ready = input.linkedToSpeakApp && feedback.length + questions.length + followUps.length > 0;
  if (!ready) return { ready: false, thankYouDraft: '', improvementPoints: [], hasFollowUps: false };

  const greeting = input.interviewers?.trim() ? `Hi ${input.interviewers.trim()},` : 'Hello,';
  const role = input.jobTitle.trim();
  const atCompany = input.companyName?.trim() ? ` at ${input.companyName.trim()}` : '';
  const thankYouDraft = [
    greeting,
    '',
    `Thank you for taking the time to speak with me about the ${role} role${atCompany}.`,
    questions[0]
      ? `I especially appreciated our discussion around “${questions[0].slice(0, 160)}” and the opportunity to learn more about the role.`
      : 'I appreciated our conversation and the opportunity to learn more about the role.',
    '',
    'Best,',
  ].join('\n');

  // These are verbatim reviewed notes, not model-authored recommendations.
  return { ready: true, thankYouDraft, improvementPoints: [...feedback, ...questions].slice(0, 6), hasFollowUps: followUps.length > 0 };
}
