/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { itemDraft, itemFromForm, blankItem, compareItems, ITEM_KINDS, ITEM_STATUSES, type CareerItemField, type CareerItemFilter, type ItemKind, type ItemStatus, type Readiness } from '../../career/model';
import { CareerError, confirmItem, createManualItem, createSource, deleteItem, editItem, getItem, getSource, listItems, listSources, rejectItem, reprocessSource, setReadiness } from '../../career/store';
import { readResumeUpload, resumeUploadLimit } from '../upload';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { CareerItemFormPage, CareerPage } from '../pages/career';

// ADR 1039: Career Master. Every write here is the person's own — an
// import, a paste, an edit, a confirm, a reject. Nothing reads a source,
// spends AI, or sends anything; the uploaded file's bytes are never kept
// (only the extracted text), and the original is never rewritten.
export const careerRoute = new Hono();

const MIN_PASTE_CHARS = 50;

const flashOf = (c: { req: { header: (n: string) => string | undefined } }) => parseFlashCookie(c.req.header('cookie'));

const REFUSED: Record<CareerItemField, MessageKey> = {
  kind: 'career.refused.kind',
  text: 'career.refused.text',
  evidenceLevel: 'career.refused.evidenceLevel',
  employer: 'career.refused.employer',
  role: 'career.refused.role',
  startDate: 'career.refused.startDate',
  endDate: 'career.refused.endDate',
  context: 'career.refused.context',
  skills: 'career.refused.skills',
};

function readFilter(c: Context): CareerItemFilter {
  const status = c.req.query('status');
  const kind = c.req.query('kind');
  return {
    status: status && (ITEM_STATUSES as readonly string[]).includes(status) ? (status as ItemStatus) : 'all',
    kind: kind && (ITEM_KINDS as readonly string[]).includes(kind) ? (kind as ItemKind) : 'all',
    q: (c.req.query('q') ?? '').slice(0, 200),
  };
}

careerRoute.get('/career', async (c) => {
  const sourceId = idParam(c.req.query('source'));
  const source = !Number.isNaN(sourceId) ? await getSource(sourceId).catch(() => null) : null;
  const sources = await listSources();
  const current = source ?? sources[0] ?? null;
  const items = current ? (await listItems(current.id)).sort(compareItems) : [];
  return c.html(<CareerPage sources={sources} current={current} items={items} filter={readFilter(c)} flash={flashOf(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

careerRoute.post('/career/sources/:id/reprocess', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  try {
    const { source, draftCount } = await reprocessSource(id);
    return flashRedirect(`/career?source=${source.id}`, 'ok', t('career.flash.reprocessed', { version: source.version, n: draftCount }));
  } catch (err) {
    if (err instanceof CareerError && err.code === 'not_found') return flashRedirect('/career', 'err', t('career.refused.gone'));
    throw err;
  }
});

careerRoute.post('/career/import', resumeUploadLimit('/career'), async (c) => {
  const form = await c.req.parseBody();
  const upload = await readResumeUpload(form);
  if ('error' in upload) return flashRedirect('/career', 'err', upload.error);
  const { source, draftCount } = await createSource(upload.text, upload.sourceFilename);
  return flashRedirect(`/career?source=${source.id}`, 'ok', t('career.flash.imported', { version: source.version, n: draftCount }));
});

careerRoute.post('/career/paste', async (c) => {
  const form = await c.req.parseBody();
  const text = typeof form.text === 'string' ? form.text.trim() : '';
  if (text.length < MIN_PASTE_CHARS) return flashRedirect('/career', 'err', t('career.flash.pasteTooShort', { n: MIN_PASTE_CHARS }));
  const { source, draftCount } = await createSource(text, null);
  return flashRedirect(`/career?source=${source.id}`, 'ok', t('career.flash.imported', { version: source.version, n: draftCount }));
});

careerRoute.post('/career/sources/:id/readiness', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const readiness = (c.req.query('to') === 'ready' ? 'ready' : 'draft') as Readiness;
  await setReadiness(id, readiness);
  return flashRedirect(`/career?source=${id}`, 'ok', t('career.flash.readinessSaved'));
});

careerRoute.get('/career/items/new', async (c) => {
  const sourceId = idParam(c.req.query('source'));
  if (Number.isNaN(sourceId)) return c.notFound();
  return c.html(<CareerItemFormPage sourceId={sourceId} id={null} version={null} values={blankItem()} flash={flashOf(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

careerRoute.post('/career/items', async (c) => {
  const form = await c.req.parseBody();
  const sourceId = idParam(String(form.sourceId ?? ''));
  if (Number.isNaN(sourceId)) return c.text(t('http.badId'), 400);
  const read = itemFromForm(form);
  if (!read.ok) return c.html(<CareerItemFormPage sourceId={sourceId} id={null} version={null} values={itemDraft(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  const item = await createManualItem(sourceId, read.fields);
  return flashRedirect(`/career?source=${sourceId}`, 'ok', t('career.flash.itemAdded', { id: item.id }));
});

careerRoute.get('/career/items/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const item = await getItem(id);
  if (!item) return c.notFound();
  return c.html(<CareerItemFormPage sourceId={item.sourceId} id={id} version={item.version} values={item} flash={flashOf(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

careerRoute.post('/career/items/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const sourceId = idParam(String(form.sourceId ?? ''));
  const version = Number(form.version);
  const read = itemFromForm(form);
  if (!read.ok) return c.html(<CareerItemFormPage sourceId={sourceId} id={id} version={version} values={itemDraft(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  try {
    await editItem(id, read.fields, Number.isInteger(version) ? version : -1);
    return flashRedirect(`/career?source=${sourceId}`, 'ok', t('career.flash.itemSaved'));
  } catch (err) {
    if (!(err instanceof CareerError)) throw err;
    return flashRedirect('/career', 'err', t(err.code === 'not_found' ? 'career.refused.gone' : 'career.refused.stale'));
  }
});

async function moveAndRedirect(c: Context, move: (id: number, v: number) => Promise<{ sourceId: number }>) {
  const id = idParam(c.req.param('id')!);
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const version = Number(form.version);
  try {
    const item = await move(id, Number.isInteger(version) ? version : -1);
    return flashRedirect(`/career?source=${item.sourceId}`, 'ok', t('career.flash.itemSaved'));
  } catch (err) {
    if (!(err instanceof CareerError)) throw err;
    return flashRedirect('/career', 'err', t(err.code === 'not_found' ? 'career.refused.gone' : 'career.refused.stale'));
  }
}

careerRoute.post('/career/items/:id/confirm', (c) => moveAndRedirect(c, confirmItem));
careerRoute.post('/career/items/:id/reject', (c) => moveAndRedirect(c, rejectItem));

careerRoute.post('/career/items/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const item = await getItem(id);
  await deleteItem(id);
  return flashRedirect(item ? `/career?source=${item.sourceId}` : '/career', 'ok', t('career.flash.itemDeleted'));
});
