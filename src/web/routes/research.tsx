/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { RESEARCH_CONFIDENCE, RESEARCH_KINDS, RESEARCH_SUBJECTS, parseDay, type ResearchFields } from '../../research/model';
import { ResearchError, createResearch, editResearch, getResearch, importVerificationFindings, listResearch, moveResearch, researchCompanies, type ResearchMove } from '../../research/store';
import { ResearchDetailPage, ResearchNewPage, ResearchPage } from '../pages/research';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { idParam } from '../params';
import { t } from '../../i18n/t';

/*
 * Research facts' pages (ADR 1014). Every POST is the person's own act; the
 * import from "Is it real?" files the AI's findings as unconfirmed drafts.
 */

export const researchRoute = new Hono();

const ResearchFormSchema = z.object({
  companyName: z.string(),
  subject: z.enum(RESEARCH_SUBJECTS),
  statement: z.string(),
  sourceUrl: z.string().optional(),
  sourceTitle: z.string().optional(),
  sourceDate: z.string().optional(),
  kind: z.enum(RESEARCH_KINDS),
  confidence: z.enum(RESEARCH_CONFIDENCE),
  expiresAt: z.string().optional(),
  jobId: z.string().optional(),
  version: z.coerce.number().int().optional(),
});

const fieldsFrom = (f: z.infer<typeof ResearchFormSchema>): ResearchFields => ({
  companyName: f.companyName,
  subject: f.subject,
  statement: f.statement,
  sourceUrl: f.sourceUrl ?? null,
  sourceTitle: f.sourceTitle ?? null,
  sourceDate: parseDay(f.sourceDate),
  kind: f.kind,
  confidence: f.confidence,
  expiresAt: parseDay(f.expiresAt),
});

const REFUSAL = { not_found: 'research.flash.notFound', stale: 'research.flash.stale', not_allowed: 'research.flash.notAllowed', no_company: 'research.flash.noCompany' } as const;

researchRoute.get('/research', async (c) => {
  const company = c.req.query('company') || undefined;
  const [facts, companies] = await Promise.all([listResearch({ employerKey: company }), researchCompanies()]);
  return c.html(<ResearchPage facts={facts} companies={companies} company={company ?? null} now={new Date()} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, {
    'Set-Cookie': clearFlashCookie(),
  });
});

researchRoute.get('/research/new', (c) => {
  const jobId = idParam(c.req.query('job'));
  return c.html(<ResearchNewPage companyName={(c.req.query('company') ?? '').slice(0, 300)} jobId={Number.isNaN(jobId) ? null : jobId} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, {
    'Set-Cookie': clearFlashCookie(),
  });
});

researchRoute.post('/research', async (c) => {
  const parsed = ResearchFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect('/research/new', 'err', t('research.flash.invalid'));
  const jobId = idParam(parsed.data.jobId);
  try {
    const row = await createResearch(fieldsFrom(parsed.data), Number.isNaN(jobId) ? null : jobId);
    return flashRedirect(`/research?company=${encodeURIComponent(row.employerKey)}`, 'ok', t('research.flash.added'));
  } catch (err) {
    if (err instanceof ResearchError) return flashRedirect('/research/new', 'err', t(REFUSAL[err.code]));
    return flashRedirect('/research/new', 'err', t('research.flash.invalid'));
  }
});

researchRoute.post('/jobs/:id/research/import', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    const { added, skipped, employerKey } = await importVerificationFindings(id);
    return flashRedirect(`/research?company=${encodeURIComponent(employerKey)}`, 'ok', t('research.flash.imported', { added, skipped }));
  } catch (err) {
    if (err instanceof ResearchError) return flashRedirect(`/jobs/${id}?tab=verify`, 'err', t(REFUSAL[err.code]));
    throw err;
  }
});

researchRoute.get('/research/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const fact = Number.isNaN(id) ? null : await getResearch(id);
  if (!fact) return c.notFound();
  return c.html(<ResearchDetailPage fact={fact} now={new Date()} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

researchRoute.post('/research/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/research/${id}`;
  const parsed = ResearchFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success || parsed.data.version === undefined) return flashRedirect(back, 'err', t('research.flash.invalid'));
  try {
    await editResearch(id, fieldsFrom(parsed.data), parsed.data.version);
  } catch (err) {
    if (err instanceof ResearchError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('research.flash.invalid'));
  }
  return flashRedirect(back, 'ok', t('research.flash.saved'));
});

const MoveSchema = z.object({ move: z.enum(['confirm', 'retire', 'restore']), version: z.coerce.number().int() });

researchRoute.post('/research/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/research/${id}`;
  const parsed = MoveSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('research.flash.invalid'));
  try {
    await moveResearch(id, parsed.data.move as ResearchMove, parsed.data.version);
  } catch (err) {
    if (err instanceof ResearchError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect(back, 'ok', t(`research.flash.${parsed.data.move}`));
});
