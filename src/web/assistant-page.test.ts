import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as React from 'hono/jsx';
import { AssistantPage, Exchange } from './pages/assistant';
import { readContext, type Reply } from './assistant-run';
import { EMPTY_CONTEXT } from '../assistant/answer';
import { withLocale } from '../i18n/locale';
import type { CaseView } from './casefile-view';

(globalThis as unknown as { React: typeof React }).React = React;

const render = async (el: unknown): Promise<string> => String(await (el as { toString(): unknown }).toString());

const job = {
  id: 42,
  title: 'Senior Backend Engineer',
  company: 'monday.com',
  companyKey: 'monday com',
  status: 'APPLIED',
  pipelineStage: null,
  appliedAt: new Date('2026-12-10T09:00:00Z'),
  fetchedAt: new Date('2026-12-01T09:00:00Z'),
  location: 'Tel Aviv',
  workplace: 'HYBRID',
  salary: { min: null, max: null, currency: null, period: null },
  engaged: true,
};

const view = {
  file: {
    job: { id: 42, title: 'Senior Backend Engineer', appliedAt: new Date('2026-12-10T09:00:00Z'), status: 'APPLIED', pipelineStage: 'screen' },
    input: { interactions: [{ id: 1, contactId: 7, contactName: 'Dana', at: '2026-12-11', channel: 'phone', direction: 'outbound', summary: 'Sent my CV.' }], tasks: [] },
    rounds: [],
  },
  company: 'monday.com',
  statusText: 'Applied',
  stageText: 'Recruiter screen',
  steps: [{ text: 'Due 2 Jan', title: 'Call Dana back', href: '/today', urgent: false }],
  events: [],
  latest: null,
} as unknown as CaseView;

const statusReply: Reply = {
  question: 'התקשרה אליי מגייסת ממאנדיי <script>alert(1)</script>',
  understood: { intent: 'status', companies: [{ key: 'monday com', name: 'monday.com', how: 'sounds', word: 'מאנדיי' }], period: null, waitDays: null },
  body: {
    kind: 'job',
    intent: 'status',
    via: 'company',
    view,
    stageName: (k) => k,
    appliedDay: '2026-12-10',
    foundDay: '2026-12-01',
    statusEvents: [],
    people: [{ id: 7, name: 'Dana', title: 'Talent Partner', kind: 'recruiter', companyKey: 'monday com' }],
    recruiterContact: null,
    notes: null,
    requirements: [],
    siblings: [],
  },
  context: { focus: 42, options: [], intent: 'status' },
  trace: [{ tool: 'job-file', rows: 3 }],
};

const optionsReply: Reply = {
  question: 'Wix called',
  understood: { intent: 'status', companies: [{ key: 'wix', name: 'Wix', how: 'name', word: 'wix' }], period: null, waitDays: null },
  body: { kind: 'options', reason: 'several', jobs: [{ ...job, id: 1, company: 'Wix' }, { ...job, id: 2, company: 'Wix', title: 'Product Manager' }], more: 0 },
  context: { focus: null, options: [1, 2], intent: 'status' },
  trace: [],
};

describe('the assistant page', () => {
  it('is right to left in Hebrew, says no model reads the question, and links to the job and the case file', async () => {
    const html = await withLocale('he', () => render(AssistantPage({ reply: statusReply, failed: false, empty: false, context: statusReply.context, pageJob: null })));
    assert.match(html, /<html lang="he" dir="rtl">/);
    assert.match(html, /אף מודל AI לא קורא את השאלה/);
    assert.match(html, /href="\/jobs\/42"/);
    assert.match(html, /href="\/jobs\/42\/file"/);
    assert.match(html, /href="\/contacts\/7"/);
    // The sound-alike reading is said back as a guess.
    assert.match(html, /לפי הצליל/);
    // The question is data: escaped, never markup.
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script&gt;/);
    // The stored next step carries its own words; the form keeps the focus for a follow-up.
    assert.match(html, /Call Dana back/);
    assert.match(html, /name="context" value="\{&quot;focus&quot;:42/);
  });

  it('labels the textarea and announces the answer', async () => {
    const html = await render(AssistantPage({ reply: null, failed: false, empty: false, context: EMPTY_CONTEXT, pageJob: 5 }));
    assert.match(html, /<label for="assistant-question"/);
    assert.match(html, /id="assistant-question"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /name="job" value="5"/);
  });

  it('offers each option as a pick that carries the question and the context', async () => {
    const html = await render(Exchange({ reply: optionsReply }));
    assert.match(html, /more than one job at Wix/);
    assert.equal((html.match(/name="question" value="\d"/g) ?? []).length, 2);
    assert.match(html, /aria-label="Ask about Product Manager"/);
  });

  it('shows an error without an answer when the records could not be read', async () => {
    const html = await render(AssistantPage({ reply: null, failed: true, empty: false, context: EMPTY_CONTEXT, pageJob: null }));
    assert.match(html, /role="alert"/);
    assert.match(html, /could not read your records/);
  });
});

describe('the wider answers', () => {
  const base: Pick<Reply, 'question' | 'understood' | 'trace'> = { question: 'q', understood: { intent: null, companies: [], period: null, waitDays: null }, trace: [] };

  it('refuses to act and points to where the person acts, in Hebrew', async () => {
    const html = await withLocale('he', () => render(Exchange({ reply: { ...base, body: { kind: 'refused', jobId: 42 }, context: EMPTY_CONTEXT } })));
    assert.match(html, /אני רק קורא את הרשומות שלך/);
    assert.match(html, /href="\/jobs\/42"/);
    assert.match(html, /href="\/applications"/);
    // Nothing on the page can act: no form posts anywhere but back to the assistant.
    assert.doesNotMatch(html, /action="(?!\/assistant)/);
  });

  it('says which language it cannot read, without calling the interface support', async () => {
    const html = await render(Exchange({ reply: { ...base, body: { kind: 'language', language: 'uk' }, context: EMPTY_CONTEXT } }));
    assert.match(html, /questions written in Ukrainian are not understood/);
  });

  it('lists saved jobs with the arrangement and the salary as stored, and says what it does not compare', async () => {
    const saved = { ...job, id: 9, status: 'SAVED', appliedAt: null, salary: { min: 9000, max: 12000, currency: 'ILS', period: 'month' } };
    const html = await render(Exchange({ reply: { ...base, body: { kind: 'saved', jobs: [saved], more: 0, workplace: 'HYBRID', salary: 'threshold', unknownWorkplace: 2 }, context: { focus: null, options: [9], intent: 'status' } } }));
    assert.match(html, /I do not compare salary figures/);
    assert.match(html, /Only jobs stored as Hybrid/);
    assert.match(html, /2 saved jobs do not say how the work is arranged/);
    assert.match(html, /href="\/jobs\/9"/);
  });

  it('shows an interview ahead with the person’s own preparation, and its link', async () => {
    const round = { id: 5, jobId: 42, jobTitle: 'Senior Backend Engineer', company: 'monday.com', name: 'HR screen', kind: 'hr', scheduledAt: new Date('2027-01-02T10:00:00Z'), interviewers: 'Dana', prep: 'Salary range' };
    const html = await render(Exchange({ reply: { ...base, body: { kind: 'upcoming', items: [round], undated: [], scope: 'all' }, context: EMPTY_CONTEXT } }));
    assert.match(html, /href="\/interviews\/5"/);
    assert.match(html, /Salary range/);
  });

  it('marks an overdue follow-up as overdue', async () => {
    const task = { id: 1, title: 'Call Rina back', dueOn: '2026-12-28', priority: 'normal', jobId: 3, jobTitle: 'Senior Accountant', company: 'Tnuva', contactId: 4, contactName: 'Rina' };
    const html = await render(Exchange({ reply: { ...base, body: { kind: 'tasks', items: [task], today: '2026-12-30' }, context: EMPTY_CONTEXT } }));
    assert.match(html, /Overdue since/);
    assert.match(html, /href="\/contacts\/4"/);
  });
});

describe('readContext', () => {
  it('reads the context the form carries back, and forgets anything else', () => {
    assert.deepEqual(readContext('{"focus":3,"options":[1,2],"intent":"prep"}'), { focus: 3, options: [1, 2], intent: 'prep' });
    assert.deepEqual(readContext('{"focus":-1,"options":"x","intent":"rm -rf"}'), { focus: null, options: [], intent: null });
    assert.deepEqual(readContext('not json'), EMPTY_CONTEXT);
    assert.deepEqual(readContext(undefined), EMPTY_CONTEXT);
  });
});

describe('the conversation kept in the tab', () => {
  it('reads what it stored and keeps only the newest exchanges', async () => {
    // @ts-expect-error — plain JS with no declaration file; the shape is asserted below.
    const mod = await (import('./public/assistant.mjs') as Promise<{ readStore: (raw: string | null) => { items: string[]; context: string }; withExchange: (s: unknown, h: string, c: string) => { items: string[]; context: string }; MAX_KEPT: number }>);
    assert.deepEqual(mod.readStore(null), { items: [], context: '' });
    assert.deepEqual(mod.readStore('{"items":[1,"<p>a</p>"],"context":"{}"}'), { items: ['<p>a</p>'], context: '{}' });
    let store = mod.readStore(null);
    for (let i = 0; i < mod.MAX_KEPT + 5; i++) store = mod.withExchange(store, `<p>${i}</p>`, `${i}`);
    assert.equal(store.items.length, mod.MAX_KEPT);
    assert.equal(store.items[0], '<p>5</p>');
    assert.equal(store.context, String(mod.MAX_KEPT + 4));
  });
});
