import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { caseView, casefileMarkdown, eventText, stepView } from './casefile-view';
import type { CaseFile } from '../casefile/store';

const at = (iso: string) => new Date(iso);
const stageName = (key: string | null) => (key === null ? null : key === 'screen' ? 'Recruiter screen' : key);

function file(): CaseFile {
  return {
    job: {
      id: 7,
      title: 'Senior | Node *engineer*',
      url: 'https://example.com/jobs/7',
      status: 'APPLIED',
      pipelineStage: 'screen',
      fetchedAt: at('2026-10-01T09:00:00Z'),
      alertedAt: null,
      appliedAt: at('2026-10-05T09:00:00Z'),
      fitScore: 88,
      employer: 'Acme',
      employerKey: 'acme',
      appliedResumeVersion: 2,
      appliedResume: { name: 'cv.docx' },
      company: { name: 'Acme', atsType: 'GREENHOUSE' },
    },
    input: {
      job: { id: 7, status: 'APPLIED', pipelineStage: 'screen', fetchedAt: at('2026-10-01T09:00:00Z'), alertedAt: null, appliedAt: at('2026-10-05T09:00:00Z'), appliedResume: { name: 'cv.docx', version: 2 } },
      stageEvents: [{ fromStage: 'applied', toStage: 'screen', occurredOn: '2026-10-10' }],
      tasks: [],
      matches: [{ id: 1, resumeName: 'cv.docx', resumeVersion: 2, score: 81, draft: false, createdAt: at('2026-10-02T08:00:00Z') }],
      letters: [],
      documents: [],
      pack: null,
      interactions: [],
      rounds: [],
      offer: null,
    },
    letters: [],
    contacts: [{ id: 3, name: 'Dana', title: 'Recruiter', kind: 'recruiter', strength: 'medium', doNotContact: false }],
    drafts: [],
    rounds: [],
    offer: null,
    answers: [{ id: 4, question: 'Expected salary?', topic: 'salary', sensitive: true, language: 'en' }],
    researchCount: 0,
  } as unknown as CaseFile;
}

describe('case file: words', () => {
  it('names a stage move by its columns and a stored value it does not know as itself', () => {
    assert.equal(eventText({ at: at('2026-10-10T00:00:00Z'), kind: 'stage', from: null, to: 'screen' }, stageName), 'Put on Recruiter screen');
    assert.match(eventText({ at: at('2026-10-10T00:00:00Z'), kind: 'interaction', contactName: 'Dana', channel: 'pigeon', direction: 'inbound' }, stageName), /^pigeon with Dana/);
  });

  it('links every next step to the page that does it', () => {
    assert.equal(stepView({ kind: 'compare' }, 7).href, '/jobs/7?tab=match');
    assert.equal(stepView({ kind: 'prepare-interview', roundId: 5, name: 'Tech', at: null }, 7).href, '/interviews/5');
    assert.equal(stepView({ kind: 'approve-documents', count: 2 }, 7).text, '2 documents wait for your approval');
  });
});

describe('case file: Markdown', () => {
  it('escapes the data, keeps contact details out and flags a sensitive answer', () => {
    const view = caseView(file(), { company: 'Acme', statusText: 'Applied', stageName, today: '2026-10-23' });
    const md = casefileMarkdown(view, stageName);
    assert.equal(md.split('\n')[0], '# Senior \\| Node \\*engineer\\*');
    assert.match(md, /Applied · Recruiter screen/);
    assert.match(md, /Applied with cv\.docx \(version 2\)/);
    assert.match(md, /- Expected salary\? \(.+, Sensitive\)/);
    assert.match(md, /- Dana, Recruiter \(/);
    assert.ok(!md.includes('dana@acme.example'));
    assert.match(md, /## Timeline/);
  });
});
