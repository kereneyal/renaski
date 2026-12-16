/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { DOC_KINDS, SEND_CHANNELS, type DocMove } from '../../documents/model';
import { DocumentError, deleteDocument, getDocumentFile, keepDocument, listDocuments, moveDocument, setDocumentClaims } from '../../documents/store';
import { getPack, getPackFile } from '../../pack/store';
import { listCoverLettersForJob } from '../../resume/store';
import { buildLetterDocx, DOCX_MIME } from '../../resume/docx-write';
import { letterHead, letterPaper } from '../../resume/letter-head';
import { toStringArray } from '../../text-utils';
import { DocumentsPage } from '../pages/documents';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { displayZone } from '../display-zone';
import { idParam } from '../params';
import { readResumeUpload, resumeUploadLimit } from '../upload';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The documents kept for a job (ADR 1017). Every POST is the person's own
 * act; nothing here sends a file anywhere.
 */

export const documentsRoute = new Hono();

const REFUSAL: Record<DocumentError['code'], MessageKey> = {
  not_found: 'documents.flash.notFound',
  stale: 'documents.flash.stale',
  not_allowed: 'documents.flash.notAllowed',
  blocked: 'documents.flash.blocked',
  empty: 'documents.flash.empty',
};

const page = (jobId: number) => `/jobs/${jobId}/documents`;

documentsRoute.get('/jobs/:id/documents', async (c) => {
  const id = idParam(c.req.param('id'));
  const job = Number.isNaN(id) ? null : await prisma.job.findUnique({ where: { id }, select: { id: true, title: true } });
  if (!job) return c.notFound();
  const [documents, claims, pack, letters] = await Promise.all([
    listDocuments(id),
    prisma.claim.findMany({ where: { verificationStatus: 'verified' }, orderBy: { id: 'asc' }, select: { id: true, canonicalText: true } }),
    getPack(id),
    prisma.coverLetter.count({ where: { jobId: id } }),
  ]);
  return c.html(
    <DocumentsPage job={job} documents={documents} claims={claims} packReady={pack?.status === 'ready' && pack.text !== null} hasLetter={letters > 0} flash={parseFlashCookie(c.req.header('cookie'))} />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

async function keep(jobId: number, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    if (err instanceof DocumentError) return flashRedirect(page(jobId), 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect(page(jobId), 'ok', t('documents.flash.kept'));
}

const KindSchema = z.enum(DOC_KINDS);

documentsRoute.post('/jobs/:id/documents', resumeUploadLimit('/jobs'), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const form = await c.req.parseBody();
  const kind = KindSchema.safeParse(form.kind);
  if (!kind.success) return flashRedirect(page(id), 'err', t('documents.flash.invalid'));
  const upload = await readResumeUpload(form);
  if ('error' in upload) return flashRedirect(page(id), 'err', upload.error);
  const name = typeof form.name === 'string' && form.name.trim() ? form.name.trim().slice(0, 200) : upload.sourceFilename.slice(0, 200);
  return keep(id, () =>
    keepDocument(id, { kind: kind.data, name, origin: 'upload', sourceRef: null, fileName: upload.sourceFilename.slice(0, 200), mimeType: upload.mimeType }, upload.original, upload.text),
  );
});

/** The application pack's resume, as the file it prepared. */
documentsRoute.post('/jobs/:id/documents/from-pack', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const [pack, file] = await Promise.all([getPack(id), getPackFile(id, 'docx')]);
  if (!pack || pack.status !== 'ready' || !pack.text || !file) return flashRedirect(page(id), 'err', t('documents.flash.noPack'));
  return keep(id, () =>
    keepDocument(
      id,
      { kind: 'resume', name: file.fileName.replace(/\.docx$/i, ''), origin: 'pack', sourceRef: pack.finishedAt ? `pack:${pack.finishedAt.getTime()}` : 'pack', fileName: file.fileName, mimeType: DOCX_MIME },
      file.bytes,
      pack.text as string,
    ),
  );
});

/** The latest cover letter, as the .docx its own download gives. */
documentsRoute.post('/jobs/:id/documents/from-letter', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const [letter] = await listCoverLettersForJob(id);
  const job = await prisma.job.findUnique({ where: { id }, select: { countries: true } });
  if (!letter || !job) return flashRedirect(page(id), 'err', t('documents.flash.noLetter'));
  const resume = await prisma.resume.findUnique({ where: { id: letter.resumeId }, select: { text: true } });
  const text = letter.editedText ?? letter.text;
  const paper = letterPaper(job.countries);
  const bytes = buildLetterDocx(text, { paper, head: letterHead(resume?.text ?? '', paper, new Date(), displayZone()) });
  return keep(id, () =>
    keepDocument(id, { kind: 'cover_letter', name: t('documents.letterName'), origin: 'letter', sourceRef: `letter:${letter.id}`, fileName: 'cover-letter.docx', mimeType: DOCX_MIME }, bytes, text),
  );
});

documentsRoute.get('/documents/:id/file', async (c) => {
  const id = idParam(c.req.param('id'));
  const file = Number.isNaN(id) ? null : await getDocumentFile(id);
  if (!file) return c.notFound();
  const ascii = file.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return c.body(new Uint8Array(file.bytes), 200, {
    'Content-Type': file.mimeType,
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    'X-Content-Type-Options': 'nosniff',
  });
});

/** The job a document belongs to, for the redirect back. */
async function jobOf(id: number): Promise<number | null> {
  const row = await prisma.jobDocument.findUnique({ where: { id }, select: { jobId: true } });
  return row?.jobId ?? null;
}

async function act(id: number, run: () => Promise<unknown>, ok: MessageKey) {
  const jobId = await jobOf(id);
  if (jobId === null) return flashRedirect('/jobs', 'err', t('documents.flash.notFound'));
  const back = `${page(jobId)}#document-${id}`;
  try {
    await run();
  } catch (err) {
    if (err instanceof DocumentError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    if (err instanceof z.ZodError) return flashRedirect(back, 'err', t('documents.flash.sentInvalid'));
    throw err;
  }
  return flashRedirect(back, 'ok', t(ok));
}

const RevSchema = z.coerce.number().int();

documentsRoute.post('/documents/:id/claims', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const form = await c.req.parseBody({ all: true });
  const rev = RevSchema.safeParse(Array.isArray(form.rev) ? form.rev[0] : form.rev);
  if (!rev.success) return c.notFound();
  return act(id, () => setDocumentClaims(id, toStringArray(form.claimIds), rev.data), 'documents.flash.claimsSaved');
});

const MoveSchema = z.object({ move: z.enum(['approve', 'unapprove', 'mark_sent']), rev: RevSchema, sentTo: z.string().optional(), channel: z.enum(SEND_CHANNELS).optional() });

documentsRoute.post('/documents/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const parsed = MoveSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) {
    const jobId = await jobOf(id);
    return flashRedirect(jobId === null ? '/jobs' : page(jobId), 'err', t('documents.flash.sentInvalid'));
  }
  const { move, rev, sentTo, channel } = parsed.data;
  const sent = move === 'mark_sent' ? { sentTo: sentTo ?? '', channel: channel ?? 'other' } : undefined;
  return act(id, () => moveDocument(id, move as DocMove, rev, sent), move === 'approve' ? 'documents.flash.approved' : move === 'unapprove' ? 'documents.flash.unapproved' : 'documents.flash.markedSent');
});

documentsRoute.post('/documents/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    const jobId = await deleteDocument(id);
    return flashRedirect(page(jobId), 'ok', t('documents.flash.deleted'));
  } catch (err) {
    if (err instanceof DocumentError) return flashRedirect('/jobs', 'err', t(REFUSAL[err.code]));
    throw err;
  }
});
