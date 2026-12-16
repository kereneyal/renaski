import { prisma } from '../db';
import { listAnswers } from '../answers/store';
import { contactsForJob } from '../contacts/store';
import { listDocuments } from '../documents/store';
import { offerForJob, roundsForJob } from '../interviews/store';
import { getPack } from '../pack/store';
import { listResearch } from '../research/store';
import { listCoverLettersForJob, listMatchesForJob } from '../resume/store';
import { TIMELINE_LIMIT, type CaseInput } from './model';

/*
 * The case file's one read (ADR 1030): each part through the module that
 * owns it, the job's own rows (stage ledger, tasks) here. Nothing is written.
 */

const day = (d: Date): string => d.toISOString().slice(0, 10);

export async function loadCaseFile(jobId: number) {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      title: true,
      url: true,
      status: true,
      pipelineStage: true,
      fetchedAt: true,
      alertedAt: true,
      appliedAt: true,
      fitScore: true,
      employer: true,
      employerKey: true,
      appliedResumeVersion: true,
      appliedResume: { select: { name: true } },
      company: { select: { name: true, atsType: true } },
    },
  });
  if (!job) return null;
  const [stageEvents, tasks, matches, letters, documents, pack, people, rounds, offer, answers, research] = await Promise.all([
    prisma.jobStageEvent.findMany({ where: { jobId }, orderBy: [{ occurredOn: 'desc' }, { recordedAt: 'desc' }], take: TIMELINE_LIMIT }),
    prisma.task.findMany({ where: { jobId }, orderBy: [{ dueOn: 'asc' }, { id: 'asc' }] }),
    listMatchesForJob(jobId),
    listCoverLettersForJob(jobId),
    listDocuments(jobId),
    getPack(jobId),
    contactsForJob(jobId, job.employerKey, TIMELINE_LIMIT),
    roundsForJob(jobId),
    offerForJob(jobId),
    listAnswers({ status: 'approved' }),
    job.employerKey ? listResearch({ employerKey: job.employerKey }) : Promise.resolve([]),
  ]);

  const input: CaseInput = {
    job: {
      id: job.id,
      status: job.status,
      pipelineStage: job.pipelineStage,
      fetchedAt: job.fetchedAt,
      alertedAt: job.alertedAt,
      appliedAt: job.appliedAt,
      appliedResume: job.appliedResume ? { name: job.appliedResume.name, version: job.appliedResumeVersion } : null,
    },
    stageEvents: stageEvents.map((e) => ({ fromStage: e.fromStage, toStage: e.toStage, occurredOn: day(e.occurredOn) })),
    tasks: tasks.map((task) => ({ id: task.id, title: task.title, dueOn: day(task.dueOn), doneAt: task.doneAt })),
    matches: matches.map((m) => ({ id: m.id, resumeName: m.resume.name, resumeVersion: m.resumeVersion, score: m.matchScore, draft: m.draft, createdAt: m.createdAt })),
    letters: letters.map((l) => ({ id: l.id, kind: l.kind, gateVerdict: l.gateVerdict, edited: l.editedText !== null, createdAt: l.createdAt })),
    documents: documents.map((d) => ({ id: d.id, kind: d.kind, version: d.version, name: d.name, status: d.status, createdAt: d.createdAt, approvedAt: d.approvedAt, sentAt: d.sentAt })),
    pack: pack ? { status: pack.status, finishedAt: pack.finishedAt, sentAt: pack.sentAt } : null,
    interactions: people.interactions.map((i) => ({ id: i.id, contactId: i.contactId, contactName: i.contact.name, at: day(i.at), channel: i.channel, direction: i.direction, summary: i.summary })),
    rounds: rounds.map((r) => ({ id: r.id, name: r.name, kind: r.kind, scheduledAt: r.scheduledAt, outcome: r.outcome, hasPrep: (r.prep ?? '').trim().length > 0 })),
    offer: offer ? { status: offer.status, decisionBy: offer.decisionBy ? day(offer.decisionBy) : null } : null,
  };
  return {
    job,
    input,
    letters: letters.map((l) => ({ id: l.id, kind: l.kind, gateVerdict: l.gateVerdict, resumeName: l.resume.name, createdAt: l.createdAt })),
    contacts: people.contacts,
    drafts: people.drafts.map((d) => ({ id: d.id, contactName: d.contact.name, purpose: d.purpose, status: d.status })),
    rounds,
    offer,
    answers: answers.map((a) => ({ id: a.id, question: a.question, topic: a.topic, sensitive: a.sensitive, language: a.language })),
    researchCount: research.length,
  };
}

export type CaseFile = NonNullable<Awaited<ReturnType<typeof loadCaseFile>>>;
