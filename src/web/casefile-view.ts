import { MESSAGE_KEYS, type MessageKey } from '../i18n/catalog';
import { t } from '../i18n/t';
import { formatDateTime, formatNumber } from '../i18n/format';
import { formatDate } from './format';
import { jobHref } from './job-tabs';
import { caseTimeline, latestMatch, mdText, nextSteps, type CaseEvent, type NextStep } from '../casefile/model';
import type { CaseFile } from '../casefile/store';

/*
 * The case file in words (ADR 1030): one wording for the page and the
 * Markdown export, so the two never tell the story differently. Every value
 * the person or a source wrote is data; the sentences around it are keys.
 */

/** A stage key as its column's name; null for a cleared stage. */
export type StageName = (key: string | null) => string | null;

/** A label from a closed set of stored values, or the value itself when the set has moved on. */
const KNOWN = new Set<string>(MESSAGE_KEYS);
export function label(prefix: string, value: string): string {
  const key = `${prefix}.${value}`;
  return KNOWN.has(key) ? t(key as MessageKey) : value;
}

/** A day the calendar stored (no time of its own), as the reader's language writes it. */
function dayWords(day: string): string {
  return formatDateTime(new Date(`${day}T00:00:00Z`), { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}

/** Stage moves and interactions are kept as days; everything else carries its moment. */
export function eventWhen(event: CaseEvent): string {
  return event.kind === 'stage' || event.kind === 'interaction' ? dayWords(event.at.toISOString().slice(0, 10)) : formatDate(event.at);
}

/** What happened, in one sentence. Data inside it (a name, a title) is the caller's to mark. */
export function eventText(event: CaseEvent, stageName: StageName): string {
  switch (event.kind) {
    case 'found':
      return t('casefile.event.found');
    case 'alerted':
      return t('casefile.event.alerted');
    case 'applied':
      return t('casefile.event.applied');
    case 'stage': {
      const to = stageName(event.to);
      const from = stageName(event.from);
      return to === null ? t('timeline.cleared', { from: from ?? '' }) : from === null ? t('timeline.entered', { to }) : t('timeline.moved', { from, to });
    }
    case 'match':
      return t(event.draft ? 'casefile.event.matchDraft' : 'casefile.event.match', { resume: event.resumeName, score: formatNumber(event.score) });
    case 'letter':
      return t('casefile.event.letter', { gate: label('letter.gate', event.gate) });
    case 'document':
      return t(`casefile.event.document.${event.move}`, { name: event.name });
    case 'interaction':
      return t('casefile.event.interaction', {
        name: event.contactName,
        channel: label('contacts.channel', event.channel),
        direction: label('contacts.direction', event.direction),
      });
    case 'interview':
      return t('casefile.event.interview', { name: event.name, outcome: label('interviews.outcome', event.outcome) });
    case 'task-done':
      return t('casefile.event.taskDone', { title: event.title });
    case 'pack':
      return t(event.status === 'ready' ? 'casefile.event.packReady' : 'casefile.event.packStopped');
  }
}

export interface StepView {
  text: string;
  /** The task's own words, shown beside the sentence; null for a suggestion. */
  title: string | null;
  href: string;
  urgent: boolean;
}

/** One next step as a sentence and the page that does it. Nothing here sends or submits. */
export function stepView(step: NextStep, jobId: number): StepView {
  switch (step.kind) {
    case 'task':
      return {
        text: step.overdue ? t('today.overdueSince', { day: dayWords(step.dueOn) }) : step.today ? t('today.dueToday') : t('today.dueOn', { day: dayWords(step.dueOn) }),
        title: step.title,
        href: '/today',
        urgent: step.overdue,
      };
    case 'decide-offer':
      return { text: step.decisionBy ? t('casefile.step.offerBy', { day: dayWords(step.decisionBy) }) : t('casefile.step.offer'), title: null, href: '/offers', urgent: true };
    case 'prepare-interview':
      return { text: t('casefile.step.prepare'), title: step.name, href: `/interviews/${step.roundId}`, urgent: false };
    case 'review-pack':
      return { text: t('casefile.step.pack'), title: null, href: jobHref(jobId, 'pack'), urgent: false };
    case 'compare':
      return { text: t('casefile.step.compare'), title: null, href: jobHref(jobId, 'match'), urgent: false };
    case 'letter':
      return { text: t('casefile.step.letter'), title: null, href: jobHref(jobId, 'letter'), urgent: false };
    case 'approve-documents':
      return { text: t('casefile.step.documents', { count: step.count }), title: null, href: `/jobs/${jobId}/documents`, urgent: false };
    case 'follow-up':
      return { text: t('casefile.step.followUp', { day: dayWords(step.quietSince) }), title: null, href: `/jobs/${jobId}`, urgent: false };
  }
}

export interface CaseView {
  file: CaseFile;
  company: string;
  statusText: string;
  stageText: string | null;
  steps: StepView[];
  events: CaseEvent[];
  /** The newest comparison that is not a draft, worded. */
  latest: string | null;
}

/** Everything the page and the export say, read once. */
export function caseView(file: CaseFile, ctx: { company: string; statusText: string; stageName: StageName; today: string }): CaseView {
  const latest = latestMatch(file.input.matches);
  return {
    file,
    company: ctx.company,
    statusText: ctx.statusText,
    stageText: ctx.stageName(file.job.pipelineStage),
    steps: nextSteps(file.input, ctx.today).map((s) => stepView(s, file.job.id)),
    events: caseTimeline(file.input),
    latest: latest ? t('casefile.event.match', { resume: latest.resumeName, score: formatNumber(latest.score) }) : null,
  };
}

const line = (text: string): string => mdText(text);

/** The case file as Markdown, the person's own copy. Contact details are not in it; nothing in it is sent. */
export function casefileMarkdown(view: CaseView, stageName: StageName): string {
  const { file } = view;
  const out: string[] = [`# ${line(file.job.title)}`, ''];
  out.push(`- ${line(t('casefile.company'))}: ${line(view.company)}`);
  out.push(`- ${line(t('casefile.status'))}: ${line(view.statusText)}${view.stageText ? ` · ${line(view.stageText)}` : ''}`);
  if (file.job.fitScore !== null) out.push(`- ${line(t('casefile.fit'))}: ${formatNumber(file.job.fitScore)}`);
  if (/^https?:\/\//i.test(file.job.url)) out.push(`- [${line(t('casefile.posting'))}](<${file.job.url.replace(/>/g, '%3E')}>)`);

  out.push('', `## ${line(t('casefile.next'))}`, '');
  if (view.steps.length === 0) out.push(line(t('casefile.nextEmpty')));
  for (const s of view.steps) out.push(`- ${line(s.text)}${s.title ? `: ${line(s.title)}` : ''}`);

  out.push('', `## ${line(t('casefile.versions'))}`, '');
  if (file.input.job.appliedResume) {
    const r = file.input.job.appliedResume;
    out.push(`- ${line(t('casefile.appliedWith', { name: r.name, version: r.version ?? '—' }))}`);
  }
  for (const m of file.input.matches) out.push(`- ${line(eventText({ at: m.createdAt, kind: 'match', score: m.score, resumeName: m.resumeName, draft: m.draft }, stageName))} · ${line(formatDate(m.createdAt))}`);
  for (const l of file.letters) out.push(`- ${line(t('casefile.letterLine', { resume: l.resumeName, gate: label('letter.gate', l.gateVerdict) }))} · ${line(formatDate(l.createdAt))}`);
  for (const d of file.input.documents)
    out.push(`- ${line(t('casefile.documentLine', { name: d.name, version: d.version, kind: label('documents.kind', d.kind), status: label('documents.status', d.status) }))}`);
  if (file.input.pack) out.push(`- ${line(t('casefile.packLine', { status: file.input.pack.status }))}`);

  out.push('', `## ${line(t('casefile.answers'))}`, '');
  if (file.answers.length === 0) out.push(line(t('casefile.answersEmpty')));
  for (const a of file.answers) out.push(`- ${line(a.question)} (${line(label('answers.topic', a.topic))}${a.sensitive ? `, ${line(t('casefile.sensitive'))}` : ''})`);

  out.push('', `## ${line(t('casefile.contacts'))}`, '');
  if (file.contacts.length === 0) out.push(line(t('casefile.contactsEmpty')));
  for (const p of file.contacts)
    out.push(`- ${line(p.name)}${p.title ? `, ${line(p.title)}` : ''} (${line(label('contacts.kind', p.kind))})${p.doNotContact ? ` · ${line(t('casefile.doNotContact'))}` : ''}`);
  for (const d of file.drafts) out.push(`- ${line(t('casefile.draftLine', { name: d.contactName, status: label('contacts.draftStatus', d.status) }))}`);

  out.push('', `## ${line(t('casefile.interviews'))}`, '');
  if (file.rounds.length === 0) out.push(line(t('casefile.interviewsEmpty')));
  for (const r of file.rounds) {
    out.push(`- ${line(r.name)} (${line(label('interviews.kind', r.kind))}) · ${line(label('interviews.outcome', r.outcome))}${r.scheduledAt ? ` · ${line(formatDate(r.scheduledAt))}` : ''}`);
    if (r.prep && r.prep.trim()) out.push(`  - ${line(t('casefile.prep'))}: ${line(r.prep)}`);
  }
  if (file.offer) out.push(`- ${line(t('casefile.offerLine', { status: label('interviews.offerStatus', file.offer.status) }))}`);

  out.push('', `## ${line(t('casefile.timeline'))}`, '');
  for (const e of view.events) out.push(`- ${line(eventWhen(e))} — ${line(eventText(e, stageName))}`);
  out.push('');
  return out.join('\n');
}
