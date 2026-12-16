/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { CLAIM_STATUSES, CLAIM_TYPES, SENSITIVITIES, type ClaimFields, type ClaimMove, type ClaimStatus } from '../../claims/model';
import { draftsForResume } from '../../claims/import';
import { ClaimError, claimCounts, createClaim, editClaim, getClaim, importDraftClaims, listClaims, moveClaim } from '../../claims/store';
import { readStructure } from '../../resume/json-resume';
import { structureFromText } from '../../resume/structure-from-text';
import { ClaimDetailPage, ClaimNewPage, ClaimsPage } from '../pages/claims';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { idParam } from '../params';
import { t } from '../../i18n/t';

/*
 * The truth store's pages (ADR 1006). Every POST here is the person's own
 * action, so it is its own approval (spec §8: a claim changes only with the
 * person). Imports land as drafts.
 */

export const claimsRoute = new Hono();

const lineList = (raw: unknown) =>
  typeof raw === 'string'
    ? raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

const ClaimFormSchema = z.object({
  canonicalText: z.string(),
  type: z.enum(CLAIM_TYPES),
  sensitivity: z.enum(SENSITIVITIES).default('normal'),
  role: z.string().optional(),
  employer: z.string().optional(),
  project: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  skills: z.string().optional(),
  approvedVariants: z.string().optional(),
  evidenceNote: z.string().max(200).optional(),
  externalUseAllowed: z.literal('1').optional(),
  version: z.coerce.number().int().optional(),
});

function fieldsFrom(form: z.infer<typeof ClaimFormSchema>, evidence: ClaimFields['evidence'], metrics: ClaimFields['metrics']): ClaimFields {
  const note = form.evidenceNote?.trim();
  return {
    type: form.type,
    canonicalText: form.canonicalText,
    role: form.role ?? null,
    employer: form.employer ?? null,
    project: form.project ?? null,
    startDate: form.startDate ?? null,
    endDate: form.endDate ?? null,
    skills: lineList(form.skills),
    approvedVariants: lineList(form.approvedVariants),
    sensitivity: form.sensitivity,
    externalUseAllowed: form.externalUseAllowed === '1',
    evidence: note ? [...evidence, { kind: 'note', source: note }] : evidence,
    metrics,
  };
}

const REFUSAL = { not_found: 'claims.flash.notFound', not_allowed: 'claims.flash.notAllowed', stale: 'claims.flash.stale', invalid: 'claims.flash.invalid' } as const;

claimsRoute.get('/claims', async (c) => {
  const raw = c.req.query('status');
  const status: ClaimStatus | 'all' = raw === 'all' ? 'all' : (CLAIM_STATUSES as readonly string[]).includes(raw ?? '') ? (raw as ClaimStatus) : 'draft';
  const [claims, counts, resumes] = await Promise.all([
    listClaims(status === 'all' ? {} : { status }),
    claimCounts(),
    prisma.resume.findMany({ select: { id: true, name: true }, orderBy: { id: 'desc' }, take: 50 }),
  ]);
  return c.html(<ClaimsPage claims={claims} status={status} counts={counts} resumes={resumes} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

claimsRoute.get('/claims/new', (c) => c.html(<ClaimNewPage flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() }));

claimsRoute.post('/claims', async (c) => {
  const parsed = ClaimFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect('/claims/new', 'err', t('claims.flash.invalid'));
  try {
    const row = await createClaim(fieldsFrom(parsed.data, [], []), 'user');
    return flashRedirect(`/claims/${row.id}`, 'ok', t('claims.flash.added'));
  } catch {
    return flashRedirect('/claims/new', 'err', t('claims.flash.invalid'));
  }
});

claimsRoute.post('/claims/import', async (c) => {
  const body = await c.req.parseBody();
  const id = idParam(body.resumeId);
  const resume = Number.isNaN(id) ? null : await prisma.resume.findUnique({ where: { id }, select: { id: true, name: true, version: true, text: true, structure: true } });
  if (!resume) return flashRedirect('/claims', 'err', t('claims.flash.noResume'));
  const structure = readStructure(resume.structure) ?? structureFromText(resume.text);
  const drafts = draftsForResume(structure, resume.text, `resume #${resume.id} v${resume.version} (${resume.name})`);
  const { added, skipped } = await importDraftClaims(drafts);
  return flashRedirect('/claims?status=draft', 'ok', t('claims.flash.imported', { added, skipped }));
});

claimsRoute.get('/claims/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const claim = Number.isNaN(id) ? null : await getClaim(id);
  if (!claim) return c.notFound();
  return c.html(<ClaimDetailPage claim={claim} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

claimsRoute.post('/claims/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/claims/${id}`;
  const parsed = ClaimFormSchema.safeParse(await c.req.parseBody());
  const current = await getClaim(id);
  if (!current) return c.notFound();
  if (!parsed.success || parsed.data.version === undefined) return flashRedirect(back, 'err', t('claims.flash.invalid'));
  try {
    const evidence = Array.isArray(current.evidence) ? (current.evidence as ClaimFields['evidence']) : [];
    const metrics = Array.isArray(current.metrics) ? (current.metrics as ClaimFields['metrics']) : [];
    await editClaim(id, fieldsFrom(parsed.data, evidence, metrics), parsed.data.version);
  } catch (err) {
    if (err instanceof ClaimError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('claims.flash.invalid'));
  }
  return flashRedirect(back, 'ok', t('claims.flash.saved'));
});

const MoveSchema = z.object({ move: z.enum(['verify', 'reject', 'retire', 'restore']), version: z.coerce.number().int() });

claimsRoute.post('/claims/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const parsed = MoveSchema.safeParse(await c.req.parseBody());
  const back = c.req.header('referer')?.includes('/claims?') ? '/claims?status=draft' : `/claims/${id}`;
  if (!parsed.success) return flashRedirect(back, 'err', t('claims.flash.invalid'));
  try {
    await moveClaim(id, parsed.data.move as ClaimMove, parsed.data.version);
  } catch (err) {
    if (err instanceof ClaimError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect(back, 'ok', t(`claims.flash.${parsed.data.move}`));
});
