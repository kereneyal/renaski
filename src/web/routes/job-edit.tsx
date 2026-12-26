/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { prisma } from '../../db';
import { recordEvent } from '../../audit/store';
import { logger } from '../../logger';
import { t } from '../../i18n/t';
import { employerKey } from '../../employer';
import { classifyExistingJob, type Rescored } from '../../jobs/classify-existing';
import { collisionCandidates, saveJobEdit } from '../../jobs/job-edit-store';
import { editBase, editableOf, editedFields, planEdit, planRestore, readManualEdits, type EditPlan } from '../../jobs/manual-edits';
import { listActiveProfiles } from '../../profiles';
import { isBlankProfile } from '../../profile-guards';
import { toStringArray } from '../../text-utils';
import { spendHint } from '../cost-hint';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { editFieldOf, findCollisions, readJobEditForm, type Collision, type FormRefusal } from '../job-edit-form';
import { idParam } from '../params';
import { runFailure } from '../run-failure';
import { JobEditPage } from '../pages/job-edit';

/*
 * "Edit job details" (ADR 1076). GET draws the form; POST saves a correction,
 * POST …/restore puts one field back to the source's value. A save never
 * spends AI unless the person ticked "Recalculate the match score now"; it
 * never changes the job's status, stage, application or anything linked to
 * it, and never merges it with another job.
 */
export const jobEditRoute = new Hono();

const JOB_INCLUDE = { company: { select: { name: true, atsType: true, sourceConfig: true, watched: true } } } as const;

async function loadJob(id: number) {
  return prisma.job.findUnique({ where: { id }, include: JOB_INCLUDE });
}
type LoadedJob = NonNullable<Awaited<ReturnType<typeof loadJob>>>;

/** Whether a running search could score this job again (classify-existing.ts asks the same). */
async function canRecalc(): Promise<boolean> {
  return (await listActiveProfiles()).some((p) => !isBlankProfile(p));
}

async function draw(
  c: Context,
  job: LoadedJob,
  opts: { values?: ReturnType<typeof editableOf>; countryLines?: string[]; refusal?: FormRefusal | null; collisions?: Collision[]; recalc?: boolean; status?: 200 | 400 | 409 } = {},
) {
  const [recalcPossible, recalcHint] = await Promise.all([canRecalc(), spendHint('classifier')]);
  return c.html(
    <JobEditPage
      id={job.id}
      storedTitle={job.title}
      values={opts.values ?? editableOf(job)}
      countryLines={opts.countryLines}
      edits={readManualEdits(job.manualEdits)}
      base={editBase(editableOf(job))}
      refusal={opts.refusal ?? null}
      collisions={opts.collisions ?? []}
      canRecalc={recalcPossible}
      recalcHint={recalcHint}
      recalc={opts.recalc ?? false}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    opts.status ?? 200,
    { 'Set-Cookie': clearFlashCookie() },
  );
}

jobEditRoute.get('/jobs/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const job = await loadJob(id);
  if (!job) return c.text(t('http.notFound'), 404);
  return draw(c, job);
});

/** What the job page says after a save: saved, and the score recalculated, pending or not affected. */
function savedFlash(plan: EditPlan, outcome: Rescored | null): { kind: 'ok' | 'warn'; text: string } {
  const saved = t('jobEdit.saved');
  if (!plan.scoring) return { kind: 'ok', text: saved };
  if (outcome?.kind === 'scored') return { kind: 'ok', text: `${saved} ${t('jobEdit.scoreUpdated')}` };
  if (outcome?.kind === 'failed') return { kind: 'warn', text: `${saved} ${runFailure(t('jobEdit.recalcFailed'), outcome.reason, t('jobEdit.scorePending'))}` };
  return { kind: 'warn', text: `${saved} ${t('jobEdit.scorePending')}` };
}

/** Write the plan, log it by field name only, and re-score when the person asked to. */
async function apply(job: LoadedJob, plan: EditPlan, recalc: boolean, action: 'job.details.edited' | 'job.details.restored'): Promise<{ kind: 'ok' | 'warn'; text: string }> {
  const updated = await saveJobEdit(job, plan);
  await recordEvent({ actor: 'user', action, entityType: 'job', entityId: job.id, details: { fields: plan.changed.join(','), scoring: plan.scoring } });
  let outcome: Rescored | null = null;
  if (plan.scoring && recalc) {
    try {
      // A correction is not a verdict on the job: its status stays where the person left it.
      outcome = await classifyExistingJob({ ...job, ...updated }, { keepStatus: true });
    } catch (err) {
      logger.error({ err, jobId: job.id }, 'job-edit: recalculation failed');
      outcome = { kind: 'failed', reason: '' };
    }
  }
  logger.info({ jobId: job.id, fields: plan.changed, scoring: plan.scoring, recalculated: outcome?.kind ?? null }, 'job-edit: saved');
  return savedFlash(plan, outcome);
}

jobEditRoute.post('/jobs/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const job = await loadJob(id);
  if (!job) return c.text(t('http.notFound'), 404);
  const body = await c.req.parseBody({ all: true });
  const recalc = body.recalc === '1';
  const before = editableOf(job);
  const countryLines = toStringArray(body.countries);
  const read = readJobEditForm(body, before);
  if (!read.ok) return draw(c, job, { values: { ...before, ...partialValues(body, before) }, countryLines, refusal: read.refusal, recalc, status: 400 });
  // The page was drawn over other values: saving it would undo a change the person cannot see.
  if (body.base !== editBase(before)) return flashRedirect(`/jobs/${id}/edit`, 'err', t('jobEdit.changedSince'));
  const plan = planEdit(before, read.job, readManualEdits(job.manualEdits), new Date());
  if (plan.changed.length === 0) return flashRedirect(`/jobs/${id}`, 'ok', t('jobEdit.nothingChanged'));
  // Another stored job with this link or this role: said, and saved only once the person confirms. Never merged.
  if (plan.changed.some((f) => f === 'url' || f === 'title' || f === 'employer') && body.confirm !== '1') {
    const ref = { id, title: read.job.title, url: read.job.url, employerKey: employerKey(read.job.employer ?? job.company.name) };
    const collisions = findCollisions(ref, await collisionCandidates(ref));
    if (collisions.length > 0) return draw(c, job, { values: read.job, countryLines, collisions, recalc, status: 409 });
  }
  try {
    const said = await apply(job, plan, recalc, 'job.details.edited');
    return flashRedirect(`/jobs/${id}`, said.kind, said.text);
  } catch (err) {
    logger.error({ err, jobId: id }, 'job-edit: save failed');
    return flashRedirect(`/jobs/${id}/edit`, 'err', t('jobEdit.error.save'));
  }
});

jobEditRoute.post('/jobs/:id/edit/restore', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const job = await loadJob(id);
  if (!job) return c.text(t('http.notFound'), 404);
  const body = await c.req.parseBody({ all: true });
  const field = editFieldOf(body.field);
  const edits = readManualEdits(job.manualEdits);
  if (field === null || !editedFields(edits).includes(field)) return flashRedirect(`/jobs/${id}/edit`, 'warn', t('jobEdit.nothingToRestore'));
  if (body.base !== editBase(editableOf(job))) return flashRedirect(`/jobs/${id}/edit`, 'err', t('jobEdit.changedSince'));
  const plan = planRestore(editableOf(job), edits, field, new Date());
  if (!plan) return flashRedirect(`/jobs/${id}/edit`, 'warn', t('jobEdit.nothingToRestore'));
  try {
    const said = await apply(job, plan, false, 'job.details.restored');
    return flashRedirect(`/jobs/${id}/edit`, said.kind, `${t('jobEdit.restored', { field: t(`jobEdit.field.${field}`) })} ${said.text}`);
  } catch (err) {
    logger.error({ err, jobId: id }, 'job-edit: restore failed');
    return flashRedirect(`/jobs/${id}/edit`, 'err', t('jobEdit.error.save'));
  }
});

/** What a refused form typed, kept for the redraw: strings as sent, the rest as stored. */
function partialValues(body: Record<string, unknown>, before: ReturnType<typeof editableOf>): Partial<ReturnType<typeof editableOf>> {
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const out: Partial<ReturnType<typeof editableOf>> = {};
  for (const f of ['title', 'location', 'url', 'description'] as const) {
    const v = text(body[f]);
    if (v !== undefined) out[f] = v;
  }
  const employer = text(body.employer);
  if (employer !== undefined) out.employer = employer;
  const workplace = before.workplace;
  out.workplace = (['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN'] as const).find((w) => w === body.workplace) ?? workplace;
  out.regions = toStringArray(body.regions);
  return out;
}
