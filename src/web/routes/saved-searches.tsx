/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { blankSearch, criteriaFromJobsQuery, draftFromForm, lookDue, nextPlannedAt, searchFromForm, seenSince, type FormField } from '../../saved-searches/model';
import { countFor, createSavedSearch, deleteSavedSearch, getSavedSearch, listSavedSearches, markSeen, resultsFor, updateSavedSearch } from '../../saved-searches/store';
import { displayZone } from '../display-zone';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { SavedSearchesPage, SavedSearchFormPage, SavedSearchPage } from '../pages/saved-searches';

// ADR 1036: saved searches over the stored jobs. The GETs read; the POSTs
// write one `saved_search` row each and nothing else — no source is read, no
// job changes, nothing is sent.
export const savedSearchesRoute = new Hono();

const REFUSED: Record<FormField, MessageKey> = {
  name: 'savedSearches.refused.name',
  minFit: 'savedSearches.refused.minFit',
  hour: 'savedSearches.refused.hour',
  weekday: 'savedSearches.refused.weekday',
  mode: 'savedSearches.refused.mode',
};

const page = (c: { req: { header: (n: string) => string | undefined } }) => parseFlashCookie(c.req.header('cookie'));

savedSearchesRoute.get('/saved-searches', async (c) => {
  const now = new Date();
  const zone = displayZone();
  const searches = await listSavedSearches();
  const entries = await Promise.all(
    searches.map(async (search) => {
      const counts = await countFor(search, now);
      return { search, counts, due: lookDue(search.plan, seenSince(search), counts.fresh, now, zone), next: nextPlannedAt(search.plan, now, zone) };
    }),
  );
  return c.html(<SavedSearchesPage entries={entries} flash={page(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

// "Save this search" on /jobs lands here with the list's own query.
savedSearchesRoute.get('/saved-searches/new', (c) =>
  c.html(<SavedSearchFormPage id={null} values={blankSearch(criteriaFromJobsQuery(c.req.query()))} flash={page(c)} />, 200, { 'Set-Cookie': clearFlashCookie() }),
);

savedSearchesRoute.post('/saved-searches', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const read = searchFromForm(form);
  if (!read.ok) return c.html(<SavedSearchFormPage id={null} values={draftFromForm(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  const outcome = await createSavedSearch(read.input);
  if (!outcome.ok) return flashRedirect('/saved-searches', 'err', t('savedSearches.refused.full'));
  return flashRedirect(`/saved-searches/${outcome.id}`, 'ok', t('savedSearches.flash.created'));
});

savedSearchesRoute.get('/saved-searches/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const search = await getSavedSearch(id);
  if (!search) return c.notFound();
  const now = new Date();
  const zone = displayZone();
  const [counts, results] = await Promise.all([countFor(search, now), resultsFor(search.criteria, now)]);
  const since = seenSince(search);
  return c.html(
    <SavedSearchPage
      search={search}
      counts={counts}
      results={results}
      since={since}
      next={nextPlannedAt(search.plan, now, zone)}
      due={lookDue(search.plan, since, counts.fresh, now, zone)}
      drawnAt={now}
      flash={page(c)}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

savedSearchesRoute.get('/saved-searches/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const search = await getSavedSearch(id);
  if (!search) return c.notFound();
  return c.html(<SavedSearchFormPage id={id} values={search} flash={page(c)} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

savedSearchesRoute.post('/saved-searches/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody({ all: true });
  const read = searchFromForm(form);
  if (!read.ok) return c.html(<SavedSearchFormPage id={id} values={draftFromForm(form)} flash={{ kind: 'err', text: t(REFUSED[read.field]) }} />, 400);
  if (!(await updateSavedSearch(id, read.input))) return flashRedirect('/saved-searches', 'err', t('savedSearches.refused.gone'));
  return flashRedirect(`/saved-searches/${id}`, 'ok', t('savedSearches.flash.saved'));
});

savedSearchesRoute.post('/saved-searches/:id/seen', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  // The moment the page was drawn: a job found after it stays new. Never later than now.
  const now = new Date();
  const drawn = typeof form.at === 'string' ? new Date(form.at) : now;
  const at = Number.isNaN(drawn.getTime()) || drawn > now ? now : drawn;
  if (!(await markSeen(id, at))) return flashRedirect('/saved-searches', 'err', t('savedSearches.refused.gone'));
  return flashRedirect(`/saved-searches/${id}`, 'ok', t('savedSearches.flash.seen'));
});

savedSearchesRoute.post('/saved-searches/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  await deleteSavedSearch(id);
  return flashRedirect('/saved-searches', 'ok', t('savedSearches.flash.deleted'));
});
