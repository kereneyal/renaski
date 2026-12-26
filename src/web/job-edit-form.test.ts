import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findCollisions, readJobEditForm, readPostingUrl } from './job-edit-form';
import type { EditableJob } from '../jobs/manual-edits';

const before: EditableJob = {
  title: 'Senior QA Engineer',
  employer: 'Acme Staffing',
  location: 'New York, US',
  workplace: 'HYBRID',
  countries: ['US'],
  regions: [],
  url: 'https://boards.example.com/acme/jobs/1',
  description: 'We test payments software.',
};

const form = (over: Record<string, unknown> = {}) => ({
  title: before.title,
  employer: before.employer,
  location: before.location,
  workplace: before.workplace,
  countries: 'US',
  url: before.url,
  description: before.description,
  ...over,
});

describe('job edit form', () => {
  it('reads an unchanged form back as the stored values', () => {
    const read = readJobEditForm(form(), before);
    assert.ok(read.ok);
    assert.deepEqual(read.job, before);
  });

  it('reads a country in any spelling: Israel, IL or a flag', () => {
    for (const spelling of ['Israel', 'IL', '🇮🇱 Israel']) {
      const read = readJobEditForm(form({ countries: spelling }), before);
      assert.ok(read.ok, spelling);
      assert.deepEqual(read.job.countries, ['IL']);
    }
  });

  it('refuses a country nobody knows, naming the field', () => {
    const read = readJobEditForm(form({ countries: 'Atlantis' }), before);
    assert.equal(read.ok, false);
    if (!read.ok) assert.equal(read.refusal.field, 'countries');
  });

  it('refuses an empty title and an unknown arrangement', () => {
    const empty = readJobEditForm(form({ title: '   ' }), before);
    assert.equal(!empty.ok && empty.refusal.field, 'title');
    const bad = readJobEditForm(form({ workplace: 'MOON' }), before);
    assert.equal(!bad.ok && bad.refusal.field, 'workplace');
  });

  it('keeps only known region codes', () => {
    const read = readJobEditForm(form({ regions: ['EUROPE', 'NOWHERE', 'EUROPE'] }), before);
    assert.ok(read.ok);
    assert.deepEqual(read.job.regions, ['EUROPE']);
  });

  it('reads an empty company as none named', () => {
    const read = readJobEditForm(form({ employer: '' }), before);
    assert.ok(read.ok);
    assert.equal(read.job.employer, null);
  });

  it('keeps a short stored description editable in its other fields, and refuses clearing it', () => {
    const short = { ...before, description: 'Short.' };
    assert.ok(readJobEditForm(form({ description: 'Short.', title: 'Lead QA' }), short).ok);
    const cleared = readJobEditForm(form({ description: '  ' }), before);
    assert.equal(!cleared.ok && cleared.refusal.field, 'description');
  });

  it('collapses whitespace and control characters in one-line fields', () => {
    const read = readJobEditForm(form({ title: '  Lead\u0007  QA\nEngineer ' }), before);
    assert.ok(read.ok);
    assert.equal(read.job.title, 'Lead QA Engineer');
  });
});

describe('job edit form: the posting link', () => {
  it('takes http(s) addresses and an empty field', () => {
    assert.deepEqual(readPostingUrl('https://acme.example/careers/1'), { ok: true, url: 'https://acme.example/careers/1' });
    assert.deepEqual(readPostingUrl(''), { ok: true, url: '' });
  });

  it('refuses unsafe schemes, relative links and credentials', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/jobs/1', 'acme.example', 'https://user:pw@acme.example/x', 'ftp://acme.example/x']) {
      assert.equal(readPostingUrl(bad).ok, false, bad);
    }
    assert.equal(readPostingUrl('https://x.example/' + 'a'.repeat(2100)).ok, false);
  });
});

describe('job edit form: collisions', () => {
  const job = { id: 1, title: 'Senior QA Engineer', url: 'https://acme.example/jobs/7?utm=x', employerKey: 'acme' };

  it('finds the same posting address however it is decorated', () => {
    const hits = findCollisions(job, [{ id: 2, title: 'Other', url: 'https://www.acme.example/jobs/7/', employerKey: null }]);
    assert.deepEqual(hits, [{ id: 2, title: 'Other', why: 'link' }]);
  });

  it('finds the same role at the same employer', () => {
    const hits = findCollisions(job, [{ id: 3, title: 'Senior QA Engineer', url: '', employerKey: 'acme' }]);
    assert.deepEqual(hits, [{ id: 3, title: 'Senior QA Engineer', why: 'role' }]);
  });

  it('never reports the job itself, another employer or another role', () => {
    assert.deepEqual(
      findCollisions(job, [
        { ...job },
        { id: 4, title: 'Senior QA Engineer', url: '', employerKey: 'globex' },
        { id: 5, title: 'Product Designer', url: 'https://acme.example/jobs/8', employerKey: 'acme' },
      ]),
      [],
    );
  });
});
