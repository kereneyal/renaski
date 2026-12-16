/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { calibrate, candidatePairs, CONFIDENCES, groupPairs, MAX_GROUPS, type Confidence } from '../../duplicates/model';
import { decidePair, differentKeys, loadDecisions, undoDecision } from '../../duplicates/store';
import { loadReviewJobs } from '../../duplicates/jobs';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { DuplicatesPage } from '../pages/duplicates';

// ADR 1034: duplicate review. The page reads; the two POSTs are the person's
// own word on one pair, and each sets or takes off one annotation link at most.
export const duplicatesRoute = new Hono();

const SHOW = ['open', 'linked', 'all'] as const;
type Show = (typeof SHOW)[number];

export interface DuplicateFilters {
  confidence: Confidence | 'all';
  show: Show;
}

function parseDuplicateFilters(q: Readonly<Record<string, string | undefined>>): DuplicateFilters {
  const c = q.confidence;
  return {
    confidence: c === 'high' || c === 'medium' || c === 'low' ? c : 'all',
    show: (SHOW as readonly string[]).includes(q.show ?? '') ? (q.show as Show) : 'open',
  };
}

function duplicatesHref(f: DuplicateFilters): string {
  const usp = new URLSearchParams();
  if (f.confidence !== 'all') usp.set('confidence', f.confidence);
  if (f.show !== 'open') usp.set('show', f.show);
  const s = usp.toString();
  return s ? `/duplicates?${s}` : '/duplicates';
}

/** The return address a form may carry: this page as it was filtered, nothing else. */
function backTo(raw: unknown): string {
  return typeof raw === 'string' && /^\/duplicates(\?[\w%=&.+-]*)?$/.test(raw) ? raw : '/duplicates';
}

duplicatesRoute.get('/duplicates', async (c) => {
  const filters = parseDuplicateFilters(c.req.query());
  const [jobs, decisions] = await Promise.all([loadReviewJobs(), loadDecisions()]);
  const groups = groupPairs(jobs, candidatePairs(jobs, differentKeys(decisions)));
  const counts = Object.fromEntries(CONFIDENCES.map((k) => [k, groups.filter((g) => !g.linked && g.confidence === k).length])) as Record<Confidence, number>;
  const shown = groups.filter(
    (g) => (filters.confidence === 'all' || g.confidence === filters.confidence) && (filters.show === 'all' || (filters.show === 'linked') === g.linked),
  );
  return c.html(
    <DuplicatesPage
      filters={filters}
      back={duplicatesHref(filters)}
      jobs={new Map(jobs.map((j) => [j.id, j]))}
      groups={shown.slice(0, MAX_GROUPS)}
      more={Math.max(0, shown.length - MAX_GROUPS)}
      counts={counts}
      linkedCount={groups.filter((g) => g.linked).length}
      decisions={decisions}
      calibration={calibrate(decisions)}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

const seenLink = z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number().int().positive().nullable());
const DecideSchema = z.object({
  a: z.coerce.number().int().positive(),
  b: z.coerce.number().int().positive(),
  verdict: z.enum(['same', 'different']),
  seenA: seenLink,
  seenB: seenLink,
});

const REFUSED: Record<'missing' | 'not-offered' | 'copy-elsewhere' | 'has-copies' | 'changed', MessageKey> = {
  missing: 'duplicates.refused.missing',
  'not-offered': 'duplicates.refused.notOffered',
  'copy-elsewhere': 'duplicates.refused.copyElsewhere',
  'has-copies': 'duplicates.refused.hasCopies',
  changed: 'duplicates.refused.changed',
};

duplicatesRoute.post('/duplicates/decide', async (c) => {
  const form = await c.req.parseBody();
  const back = backTo(form.back);
  const parsed = DecideSchema.safeParse(form);
  if (!parsed.success) return flashRedirect(back, 'err', t('duplicates.refused.invalid'));
  const { a, b, verdict, seenA, seenB } = parsed.data;
  const outcome = await decidePair(a, b, verdict, { a: seenA, b: seenB });
  if (!outcome.ok) return flashRedirect(back, 'err', t(REFUSED[outcome.reason]));
  if (outcome.verdict === 'same') return flashRedirect(back, 'ok', outcome.linked === null ? t('duplicates.flash.sameAlready') : t('duplicates.flash.same', { id: outcome.linked }));
  return flashRedirect(back, 'ok', outcome.unlinked === null ? t('duplicates.flash.different') : t('duplicates.flash.differentUnlinked', { id: outcome.unlinked }));
});

duplicatesRoute.post('/duplicates/decisions/:id/undo', async (c) => {
  const id = idParam(c.req.param('id'));
  const form = await c.req.parseBody();
  const back = backTo(form.back);
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const outcome = await undoDecision(id);
  if (!outcome.ok) return flashRedirect(back, 'err', t(outcome.reason === 'missing' ? 'duplicates.refused.missing' : 'duplicates.refused.undoChanged'));
  return flashRedirect(back, 'ok', t('duplicates.flash.undone'));
});
