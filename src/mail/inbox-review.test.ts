import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyInboxMail } from './inbox-review';

const review = (subject: string, text: string, links = 0) =>
  classifyInboxMail({ subject, text, links: Array.from({ length: links }, () => ({ url: 'https://jobs.example/1', text: 'View job', context: '' })) });

describe('classifyInboxMail', () => {
  it('recognizes a job recommendation without importing it', () => {
    const result = review('Product Director @ CommIT', 'It looks like your background could be a match. View job', 1);
    assert.deepEqual(result, { kind: 'job_alert', confidence: 'high', reasons: ['job-alert-language', 'job-links'] });
  });

  it('recognizes an application acknowledgement as a review item', () => {
    const result = review('Thank you for your application: Payoneer Careers', 'We received your application for Director of Product, Growth.');
    assert.deepEqual(result, { kind: 'application_received', confidence: 'high', reasons: ['application-received-language'] });
  });

  it('gives a rejection priority even when the message starts with thanks', () => {
    const result = review('Your application: Payoneer Careers', 'Thank you for taking the time. We regret to inform you that we will not be moving forward with your application.');
    assert.deepEqual(result, { kind: 'rejection', confidence: 'medium', reasons: ['rejection-language'] });
  });

  it('leaves ambiguous mail for the person instead of guessing', () => {
    assert.equal(review('October newsletter', 'Read our company news.').kind, 'other');
  });
});
