import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MailLink, ParsedMail } from './eml';
import { MAX_CANDIDATES, candidateJob, descriptionPreviewFromMail, extractCandidates, isTrackingLink, mailJobId, pickedByDefault, splitTitle } from './extract';

const mail = (links: MailLink[], domain = 'alerts.example'): ParsedMail => ({
  from: { name: null, address: `jobs@${domain}`, domain },
  subject: 'New jobs',
  date: new Date('2026-10-22T06:00:00Z'),
  messageId: null,
  text: '',
  links,
});
const link = (url: string, text: string, context = ''): MailLink => ({ url, text, context });

describe('extractCandidates', () => {
  it('an ATS link with a role title is high, with the company from the context', () => {
    const [c] = extractCandidates(mail([link('https://jobs.lever.co/acme/1', 'Senior Backend Engineer', 'Acme · Tel Aviv')])).candidates;
    assert.equal(c?.confidence, 'high');
    assert.equal(c?.title, 'Senior Backend Engineer');
    assert.equal(c?.company, 'Acme');
    assert.equal(c?.context, 'Acme · Tel Aviv');
    assert.deepEqual(c?.reasons, ['ats-link', 'role-title']);
    assert.equal(pickedByDefault(c!), true);
  });

  it('the company from the ATS token when nothing else names it', () => {
    const [c] = extractCandidates(mail([link('https://boards.greenhouse.io/acme-labs/jobs/2', 'Data Scientist')])).candidates;
    assert.equal(c?.company, 'Acme Labs');
  });

  it('a tracking link is medium, and a link that names no posting is no candidate', () => {
    const out = extractCandidates(
      mail([
        link('https://click.mailer.example/abc', 'Product Manager at Beta'),
        link('https://beta.example/about', 'About us'),
      ]),
    );
    assert.equal(out.candidates.length, 1);
    assert.equal(out.candidates[0]?.confidence, 'medium');
    assert.equal(out.candidates[0]?.company, 'Beta');
    assert.equal(out.candidates[0]?.title, 'Product Manager');
    assert.deepEqual(out.candidates[0]?.reasons, ['role-title', 'tracking-link']);
    assert.equal(out.ignored, 1);
  });

  it('a job-shaped path with a button for words is low and unticked; the title is taken from the context when it names a role', () => {
    const [low] = extractCandidates(mail([link('https://careers.delta.example/position/9', 'Apply now')])).candidates;
    assert.equal(low?.confidence, 'low');
    assert.equal(low?.title, '');
    assert.equal(pickedByDefault(low!), false);
    const [ctx] = extractCandidates(mail([link('https://delta.example/jobs/9', 'View job', 'QA Engineer · Delta · Haifa')])).candidates;
    assert.equal(ctx?.title, 'QA Engineer');
    assert.equal(ctx?.company, 'Delta');
    assert.equal(ctx?.confidence, 'high');
    assert.ok(ctx?.reasons.includes('title-from-context'));
  });

  it('a title and its Apply button are one candidate, the better reading kept', () => {
    const out = extractCandidates(
      mail([
        link('https://jobs.lever.co/acme/1?utm_source=a', 'Apply'),
        link('https://jobs.lever.co/acme/1?utm_source=b', 'DevOps Engineer'),
      ]),
    );
    assert.equal(out.candidates.length, 1);
    assert.equal(out.candidates[0]?.title, 'DevOps Engineer');
  });

  it('leaves out housekeeping, social links, images and the sender’s home page', () => {
    const out = extractCandidates(
      mail([
        link('https://alerts.example/unsubscribe?u=1', 'Unsubscribe'),
        link('https://alerts.example/', 'Alerts'),
        link('https://www.facebook.com/jobs/1', 'Engineer'),
        link('https://cdn.example/jobs/logo.png', 'Engineer'),
        link('https://x.example/careers/privacy', 'Privacy'),
      ]),
    );
    assert.deepEqual(out, { candidates: [], ignored: 5, over: 0 });
  });

  it('a listing site is named, never requested', () => {
    const [c] = extractCandidates(mail([link('https://www.linkedin.com/jobs/view/123', 'Backend Developer')])).candidates;
    assert.ok(c?.reasons.includes('listing-site'));
    assert.ok(c?.reasons.includes('job-path'));
  });

  it('reads Hebrew titles', () => {
    const [c] = extractCandidates(mail([link('https://jobs.example.co.il/jobs/5', 'מפתח/ת Full Stack בחברת אלפא')])).candidates;
    assert.equal(c?.title, 'מפתח/ת Full Stack');
    assert.equal(c?.company, 'אלפא');
  });

  it('keeps at most MAX_CANDIDATES and counts the rest', () => {
    const links = Array.from({ length: MAX_CANDIDATES + 3 }, (_, i) => link(`https://x.example/jobs/${i}`, `Engineer ${i}`));
    const out = extractCandidates(mail(links));
    assert.equal(out.candidates.length, MAX_CANDIDATES);
    assert.equal(out.over, 3);
  });

  it('keeps an embedded description preview without following a job link', () => {
    const source = mail([link('https://cts.indeed.example/job/1', 'Product Director @ CommIT')]);
    source.text = 'Product Director\nCommIT\nJob description preview\nLead product strategy across AI-driven initiatives.\nOwn the end-to-end roadmap.\nLearn more';
    const [candidate] = extractCandidates(source).candidates;
    assert.equal(candidate?.descriptionPreview, 'Lead product strategy across AI-driven initiatives. Own the end-to-end roadmap.');
  });
});

describe('helpers', () => {
  it('splitTitle keeps a dash that is part of the role', () => {
    assert.deepEqual(splitTitle('Engineer - Acme'), { title: 'Engineer', company: 'Acme' });
    assert.deepEqual(splitTitle('Front-end Developer'), { title: 'Front-end Developer', company: null });
    assert.deepEqual(splitTitle('QA Lead | Backend team lead'), { title: 'QA Lead | Backend team lead', company: null });
  });
  it('isTrackingLink', () => {
    assert.equal(isTrackingLink(new URL('https://u123.ct.sendgrid.net/ls/click?x')), true);
    assert.equal(isTrackingLink(new URL('https://t.example.com/abc')), true);
    assert.equal(isTrackingLink(new URL('https://jobs.lever.co/acme/1')), false);
  });
  it('description preview needs the mail’s explicit heading', () => {
    assert.equal(descriptionPreviewFromMail('A role, but no heading', 'Role'), null);
  });
});

describe('candidateJob', () => {
  const now = new Date('2026-10-23T00:00:00Z');
  it('is hand-picked and undated, with the mail named in its description', () => {
    const job = candidateJob(
      { key: 'jobs.lever.co/acme/1', url: 'https://jobs.lever.co/acme/1', title: 'Engineer', company: 'Acme', context: 'Tel Aviv' },
      { subject: 'New jobs', sender: 'alerts.example', date: new Date('2026-10-22T06:00:00Z') },
      7,
      now,
    );
    assert.equal(job.externalId, mailJobId('jobs.lever.co/acme/1'));
    assert.equal(job.companyId, 7);
    assert.equal(job.handPicked, true);
    assert.equal(job.undated, true);
    assert.equal(job.employer, 'Acme');
    assert.equal(job.postedAt.toISOString(), '2026-10-22T06:00:00.000Z');
    assert.equal(job.description, 'Engineer\n\nTel Aviv\n\nEmail subject: New jobs\n\nEmail from: alerts.example');
  });
  it('a date in the future is the clock, and no company is nobody', () => {
    const job = candidateJob({ key: 'k', url: 'https://x.example/jobs/1', title: 'Dev', company: null, context: '' }, { subject: '', sender: null, date: new Date('2030-01-01') }, 1, now);
    assert.equal(job.postedAt, now);
    assert.equal(job.employer, null);
  });
});

it('two alerts about one LinkedIn job are one job, and keep nothing of either mail', () => {
  const link = (n: number) => `https://www.linkedin.com/comm/jobs/view/4483975935/?trackingId=t${n}&midSig=s${n}&eid=e${n}&otpToken=o${n}`;
  const job = (n: number) => extractCandidates({
    subject: 'New job',
    from: { address: 'jobs-noreply@linkedin.com', domain: 'linkedin.com' },
    text: '',
    links: [{ url: link(n), text: 'Director of Product', context: 'Gotfriends · Tel Aviv District, Israel (Hybrid)' }],
  } as never).candidates[0];
  assert.equal(job(1)?.key, job(2)?.key);
  assert.equal(job(1)?.url, 'https://www.linkedin.com/jobs/view/4483975935/');
});
