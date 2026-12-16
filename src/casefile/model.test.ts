import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { caseFileName, caseTimeline, isClosed, latestMatch, mdText, nextSteps, type CaseInput } from './model';

const at = (iso: string) => new Date(iso);

const base = (over: Partial<CaseInput> = {}): CaseInput => ({
  job: { id: 7, status: 'SAVED', pipelineStage: null, fetchedAt: at('2026-10-01T09:00:00Z'), alertedAt: null, appliedAt: null, appliedResume: null },
  stageEvents: [],
  tasks: [],
  matches: [],
  letters: [],
  documents: [],
  pack: null,
  interactions: [],
  rounds: [],
  offer: null,
  ...over,
});

const kinds = (input: CaseInput, today = '2026-10-23') => nextSteps(input, today).map((s) => s.kind);

describe('case file: timeline', () => {
  it('gathers every kind of event, newest first', () => {
    const input = base({
      job: { ...base().job, alertedAt: at('2026-10-01T10:00:00Z'), appliedAt: at('2026-10-05T12:00:00Z') },
      stageEvents: [{ fromStage: 'applied', toStage: 'screen', occurredOn: '2026-10-10' }],
      matches: [{ id: 1, resumeName: 'cv.docx', resumeVersion: 2, score: 81, draft: false, createdAt: at('2026-10-02T08:00:00Z') }],
      letters: [{ id: 1, kind: 'letter', gateVerdict: 'pass', edited: false, createdAt: at('2026-10-03T08:00:00Z') }],
      documents: [{ id: 1, kind: 'resume', version: 1, name: 'CV v2', status: 'sent', createdAt: at('2026-10-04T08:00:00Z'), approvedAt: at('2026-10-04T09:00:00Z'), sentAt: at('2026-10-05T11:00:00Z') }],
      interactions: [{ id: 1, contactId: 3, contactName: 'Dana', at: '2026-10-12', channel: 'email', direction: 'inbound', summary: 'Asked for a call' }],
      rounds: [{ id: 1, name: 'Recruiter call', kind: 'screen', scheduledAt: at('2026-10-14T13:00:00Z'), outcome: 'passed', hasPrep: true }],
      tasks: [{ id: 1, title: 'Thank-you note', dueOn: '2026-10-15', doneAt: at('2026-10-15T07:00:00Z') }],
    });
    const timeline = caseTimeline(input);
    assert.deepEqual(
      timeline.map((e) => e.kind),
      ['task-done', 'interview', 'interaction', 'stage', 'applied', 'document', 'document', 'document', 'letter', 'match', 'alerted', 'found'],
    );
    for (let i = 1; i < timeline.length; i++) assert.ok(timeline[i - 1]!.at >= timeline[i]!.at);
  });
});

describe('case file: next steps', () => {
  it('asks a fresh saved job for a comparison and a letter', () => {
    assert.deepEqual(kinds(base()), ['compare', 'letter']);
    // Applied on the board (an application date) without the APPLIED status still counts as sent.
    assert.deepEqual(kinds(base({ job: { ...base().job, appliedAt: at('2026-10-22T00:00:00Z') } })), []);
  });

  it('stops asking once a comparison and a letter exist, and a draft comparison does not count', () => {
    const draftOnly = base({ matches: [{ id: 1, resumeName: 'x', resumeVersion: 1, score: 50, draft: true, createdAt: at('2026-10-02T00:00:00Z') }] });
    assert.deepEqual(kinds(draftOnly), ['compare', 'letter']);
    const done = base({
      matches: [{ id: 1, resumeName: 'x', resumeVersion: 1, score: 50, draft: false, createdAt: at('2026-10-02T00:00:00Z') }],
      documents: [{ id: 1, kind: 'cover_letter', version: 1, name: 'Letter', status: 'approved', createdAt: at('2026-10-02T00:00:00Z'), approvedAt: at('2026-10-02T00:00:00Z'), sentAt: null }],
    });
    assert.deepEqual(kinds(done), []);
  });

  it('puts overdue tasks first, an offer and an unprepared interview next, then today, then the rest', () => {
    const input = base({
      job: { ...base().job, status: 'APPLIED', appliedAt: at('2026-10-05T00:00:00Z') },
      tasks: [
        { id: 3, title: 'later', dueOn: '2026-10-30', doneAt: null },
        { id: 2, title: 'today', dueOn: '2026-10-23', doneAt: null },
        { id: 1, title: 'late', dueOn: '2026-10-20', doneAt: null },
      ],
      offer: { status: 'open', decisionBy: '2026-10-28' },
      rounds: [
        { id: 1, name: 'Tech', kind: 'technical', scheduledAt: at('2026-10-25T10:00:00Z'), outcome: 'pending', hasPrep: false },
        { id: 2, name: 'Old', kind: 'screen', scheduledAt: at('2026-10-01T10:00:00Z'), outcome: 'pending', hasPrep: false },
        { id: 3, name: 'Ready', kind: 'hr', scheduledAt: at('2026-10-26T10:00:00Z'), outcome: 'pending', hasPrep: true },
      ],
    });
    const steps = nextSteps(input, '2026-10-23');
    assert.deepEqual(
      steps.map((s) => (s.kind === 'task' ? `task:${s.title}` : s.kind === 'prepare-interview' ? `prep:${s.name}` : s.kind)),
      ['task:late', 'decide-offer', 'prep:Tech', 'task:today', 'task:later'],
    );
  });

  it('asks for a follow-up only when an application has been quiet a week with nothing planned', () => {
    const applied = base({ job: { ...base().job, status: 'APPLIED', appliedAt: at('2026-10-10T00:00:00Z') }, matches: [{ id: 1, resumeName: 'x', resumeVersion: 1, score: 70, draft: false, createdAt: at('2026-10-09T00:00:00Z') }] });
    assert.deepEqual(kinds(applied, '2026-10-16'), []);
    assert.deepEqual(kinds(applied, '2026-10-17'), ['follow-up']);
    const planned = { ...applied, tasks: [{ id: 1, title: 'Ping', dueOn: '2026-10-30', doneAt: null }] };
    assert.deepEqual(kinds(planned, '2026-10-23'), ['task']);
    const answered = { ...applied, interactions: [{ id: 1, contactId: 1, contactName: 'D', at: '2026-10-20', channel: 'email', direction: 'inbound', summary: '' }] };
    assert.deepEqual(kinds(answered, '2026-10-23'), []);
  });

  it('suggests nothing on a closed application but keeps its own open tasks', () => {
    const rejected = base({ job: { ...base().job, status: 'APPLIED', pipelineStage: 'rejected' }, tasks: [{ id: 1, title: 'Ask for feedback', dueOn: '2026-10-25', doneAt: null }] });
    assert.equal(isClosed(rejected.job), true);
    assert.deepEqual(kinds(rejected), ['task']);
    assert.equal(isClosed({ status: 'DISMISSED', pipelineStage: null }), true);
  });

  it('offers a ready pack and draft documents', () => {
    const input = base({
      pack: { status: 'ready', finishedAt: at('2026-10-22T00:00:00Z'), sentAt: null },
      documents: [{ id: 1, kind: 'resume', version: 1, name: 'CV', status: 'draft', createdAt: at('2026-10-22T00:00:00Z'), approvedAt: null, sentAt: null }],
    });
    assert.deepEqual(kinds(input), ['review-pack', 'compare', 'letter', 'approve-documents']);
  });
});

describe('case file: helpers', () => {
  it('quotes the newest comparison that is not a draft', () => {
    const m = (id: number, day: string, draft = false) => ({ id, resumeName: 'x', resumeVersion: 1, score: id, draft, createdAt: at(`${day}T00:00:00Z`) });
    assert.equal(latestMatch([m(1, '2026-10-01'), m(2, '2026-10-03', true), m(3, '2026-10-02')])?.id, 3);
    assert.equal(latestMatch([]), null);
  });

  it('names the export with the id and an ASCII slug', () => {
    assert.equal(caseFileName(7, 'Senior Node.js Engineer (Remote)'), 'case-file-7-senior-node-js-engineer-remote.md');
    assert.equal(caseFileName(8, 'מפתח/ת Backend'), 'case-file-8-backend.md');
    assert.equal(caseFileName(9, 'מפתח'), 'case-file-9.md');
  });

  it('keeps a value from turning into Markdown structure', () => {
    assert.equal(mdText('# Lead\n| a | *b*'), '\\# Lead \\| a \\| \\*b\\*');
    assert.equal(mdText('- item'), '\\- item');
  });
});
