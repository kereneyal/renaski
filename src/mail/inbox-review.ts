import type { ParsedMail } from './eml';

/*
 * The first pass over an inbox item is deliberately small and pure. It helps
 * the review page choose the right question, but it does not create a job or
 * move an application. Mail content stays in memory with the caller.
 */

export type InboxReviewKind = 'job_alert' | 'application_received' | 'rejection' | 'other';
export type InboxReviewConfidence = 'high' | 'medium' | 'low';

export interface InboxReview {
  kind: InboxReviewKind;
  confidence: InboxReviewConfidence;
  /** Stable labels for the UI and tests, never copied from the email. */
  reasons: string[];
}

const MAX_CLASSIFY_CHARS = 50_000;

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase().slice(0, MAX_CLASSIFY_CHARS);

const has = (text: string, patterns: readonly RegExp[]): boolean => patterns.some((pattern) => pattern.test(text));

const REJECTION = [
  /\bnot moving forward\b/,
  /\bwill not be moving forward\b/,
  /\bregret to inform you\b/,
  /\bwere not selected\b/,
  /\bdecided not to proceed\b/,
  /\bלא נמשיך בתהליך\b/,
  /\bלא נתקדם עם מועמדותך\b/,
];

const APPLICATION_RECEIVED = [
  /\bthank you for (applying|your application)\b/,
  /\bapplication (has been )?received\b/,
  /\bwe received your application\b/,
  /\bapplication confirmation\b/,
  /\bקיבלנו את מועמדותך\b/,
  /\bתודה שהגשת מועמדות\b/,
];

const JOB_ALERT = [
  /\bjobs? (for|matching) you\b/,
  /\bbackground could be a match\b/,
  /\bnew (job|role|opportunity) match\b/,
  /\bview job\b/,
  /\brecommended job\b/,
  /\bמשרות? (חדשות?|מומלצות?)\b/,
  /\bמשרה שעשויה להתאים\b/,
];

/**
 * Categorize an already-read email for a human review queue. Rejection wins
 * over an acknowledgement because a rejection commonly thanks the applicant.
 * This must remain conservative: "other" is safer than a wrong update.
 */
export function classifyInboxMail(mail: Pick<ParsedMail, 'subject' | 'text' | 'links'>): InboxReview {
  const subject = normalize(mail.subject);
  const body = normalize(mail.text);
  const combined = `${subject}\n${body}`;

  if (has(combined, REJECTION)) return { kind: 'rejection', confidence: has(subject, REJECTION) ? 'high' : 'medium', reasons: ['rejection-language'] };
  if (has(combined, APPLICATION_RECEIVED)) {
    return { kind: 'application_received', confidence: has(subject, APPLICATION_RECEIVED) ? 'high' : 'medium', reasons: ['application-received-language'] };
  }
  if (has(combined, JOB_ALERT) || mail.links.length > 0 && /\b(job|role|career|position|משרה)\b/u.test(combined)) {
    return {
      kind: 'job_alert',
      confidence: mail.links.length > 0 && has(combined, JOB_ALERT) ? 'high' : 'medium',
      reasons: mail.links.length > 0 ? ['job-alert-language', 'job-links'] : ['job-alert-language'],
    };
  }
  return { kind: 'other', confidence: 'low', reasons: ['no-conservative-match'] };
}
