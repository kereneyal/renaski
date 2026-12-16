/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { listResearch, toResearchRecord } from '../../research/store';
import { getCompanyCompSummary } from '../../compensation/store';
import { researchState } from '../../research/model';
import { contactsAt } from '../../contacts/store';
import { blankTarget, compareTargets, gapsOf, parseTargetFilter, passesFilter, targetDraft, targetFromForm, type TargetField } from '../../targets/model';
import { TargetError, createTarget, deleteTarget, editTarget, getTarget, holdingsFor, jobsWithoutResearch, listTargets, openJobsAt, openTasksAt } from '../../targets/store';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { TargetFormPage, TargetPage, TargetsPage } from '../pages/targets';

// ADR 1037: target companies. The GETs read what this machine holds; the
// POSTs write one `target_company` row each and nothing else — no source is
// read, no company is watched, nothing is sent.
export const targetsRoute = new Hono();

const REFUSED: Record<TargetField, MessageKey> = {
  name: 'targets.refused.name',
  interest: 'targets.refused.interest',
  sector: 'targets.refused.sector',
  priority: 'targets.refused.priority',
  notes: 'targets.refused.notes',
};

/** How many postings, people and follow-ups a company's page lists, and how many postings the gap list names. */
const DETAIL_LIMIT = 30;
const LACKING_LIMIT = 20;

const flashOf = (c: { req: { header: (n: string) => string | undefined } }) => parseFlashCookie(c.req.header('cookie'));

targetsRoute.get('/targets', async (c) => {
  const now = new Date();
  const filter = parseTargetFilter(c.req.query('show'));
  const targets = (await listTargets()).sort(compareTargets);
  const keys = targets.map((r) => r.employerKey);
  const [holdings, lacking] = await Promise.all([holdingsFor(keys, now), jobsWithoutResearch(keys, now, LACKING_LIMIT)]);
  const entries = targets.map((target) => {
    const h = holdings.get(target.employerKey)!;
    return { target, holdings: h, gaps: gapsOf(target.interest, h) };
  });
  const targeted = new Map(targets.map((r) => [r.employerKey, r.id]));
  return c.html(
    <TargetsPage
      entries={entries.filter((e) => passesFilter(filter, e.target.interest, e.gaps))}
      all={entries}
      filter={filter}
      lacking={lacking.map((job) => ({ job, targetId: job.employerKey ? (targeted.get(job.employerKey) ?? null) : null }))}
      flash={flashOf(c)}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

// "Track this company" from the gap list (or any link) lands here with the name.
targetsRoute.get('/targets/new', (c) =>
  c.html(<TargetFormPage id={null} version={null} values={blankTarget(c.req.query('company') ?? '')} flash={flashOf(c)} />, 200, { 'Set-Cookie': clearFlashCookie() }),
);

/** A refusal the store makes, as the page's flash; `taken` points at the target that holds the company. */
function storeRefusal(err: TargetError): { text: string; href: string | null } {
  switch (err.code) {
    case 'taken':
      return { text: t('targets.refused.taken'), href: err.existingId !== null ? `/targets/${err.existingId}` : null };
    case 'full':
      return { text: t('targets.refused.full'), href: null };
    case 'stale':
      return { text: t('targets.refused.stale'), href: null };
    case 'not_found':
      return { text: t('targets.refused.gone'), href: null };
  }
}

targetsRoute.post('/targets', async (c) => {
  const form = await c.req.parseBody();
  const read = targetFromForm(form);
  if (!read.ok) return c.html(<TargetFormPage id={null} version={null} values={targetDraft(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  try {
    const row = await createTarget(read.fields, read.key);
    return flashRedirect(`/targets/${row.id}`, 'ok', t('targets.flash.created'));
  } catch (err) {
    if (!(err instanceof TargetError)) throw err;
    const refusal = storeRefusal(err);
    return c.html(<TargetFormPage id={null} version={null} values={targetDraft(form)} flash={{ kind: 'err', text: refusal.text }} existing={refusal.href} />, 400);
  }
});

targetsRoute.get('/targets/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const target = await getTarget(id);
  if (!target) return c.notFound();
  const now = new Date();
  const [holdings, jobs, research, contacts, tasks, compSummary] = await Promise.all([
    holdingsFor([target.employerKey], now),
    openJobsAt(target.employerKey, DETAIL_LIMIT),
    listResearch({ employerKey: target.employerKey }),
    contactsAt(target.employerKey, DETAIL_LIMIT),
    openTasksAt(target.employerKey, DETAIL_LIMIT),
    getCompanyCompSummary(target.employerKey),
  ]);
  const h = holdings.get(target.employerKey)!;
  const states = research.map((r) => researchState(toResearchRecord(r), now));
  return c.html(
    <TargetPage
      target={target}
      holdings={h}
      gaps={gapsOf(target.interest, h)}
      jobs={jobs}
      research={{ usable: states.filter((s) => s === 'usable').length, unconfirmed: states.filter((s) => s === 'unconfirmed').length }}
      contacts={contacts}
      tasks={tasks}
      compSummary={compSummary}
      flash={flashOf(c)}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

targetsRoute.get('/targets/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const target = await getTarget(id);
  if (!target) return c.notFound();
  return c.html(<TargetFormPage id={id} version={target.version} values={target} flash={flashOf(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

targetsRoute.post('/targets/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const version = Number(form.version);
  const read = targetFromForm(form);
  if (!read.ok) return c.html(<TargetFormPage id={id} version={version} values={targetDraft(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  try {
    await editTarget(id, read.fields, read.key, Number.isInteger(version) ? version : -1);
    return flashRedirect(`/targets/${id}`, 'ok', t('targets.flash.saved'));
  } catch (err) {
    if (!(err instanceof TargetError)) throw err;
    if (err.code === 'not_found') return flashRedirect('/targets', 'err', t('targets.refused.gone'));
    const refusal = storeRefusal(err);
    return c.html(<TargetFormPage id={id} version={version} values={targetDraft(form)} flash={{ kind: 'err', text: refusal.text }} existing={refusal.href} />, 400);
  }
});

targetsRoute.post('/targets/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  await deleteTarget(id);
  return flashRedirect('/targets', 'ok', t('targets.flash.deleted'));
});
