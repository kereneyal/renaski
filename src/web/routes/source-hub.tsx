/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AtsType } from '../../generated/prisma/client';
import { probeAts } from '../../ats-probe';
import { isUniqueViolation, prisma } from '../../db';
import { t } from '../../i18n/t';
import { getSettings, getSourceKeys } from '../../settings';
import { catalogOffers, placeSource, type Placement } from '../../source-catalog/placement';
import { catalogKeyOf, installableDefinitions } from '../../source-catalog/registry';
import { parseRolloutStage, rolloutReached } from '../../source-catalog/rollout';
import { loadMarkets } from '../../source-catalog/store';
import { hubTotals, NO_COUNTS, orderRows, parseShow, shownRows, sourceRow } from '../../source-hub/model';
import { loadHub, loadSourceDetail } from '../../source-hub/store';
import { flashRedirect } from '../flash';
import { idParam } from '../params';
import { SourceDetailPage, SourceHubPage } from '../pages/source-hub';

// ADR 1035: the source health hub. Both pages read; nothing here asks a
// source anything or writes a row — every step it names is another page.
export const sourceHubRoute = new Hono();

const SOURCES = '/sources';

sourceHubRoute.get('/sources', async (c) => {
  const now = new Date();
  const show = parseShow(c.req.query('show'));
  const [hub, settings, markets] = await Promise.all([loadHub(now), getSettings(), loadMarkets()]);
  const rows = orderRows(hub.sources.map((s) => sourceRow(s, hub.ticks.get(s.id) ?? [], hub.counts.get(s.id) ?? NO_COUNTS, now)));
  const stage = parseRolloutStage(settings.sourceRollout);
  // Shadow mode computes and shows nothing: the page stays the health list it was.
  const grouped = rolloutReached(stage, 'ui');
  const catalogById = new Map(hub.catalog.map((r) => [r.id, r]));
  const placements = new Map<number, Placement>();
  if (grouped) {
    for (const r of rows) {
      const row = catalogById.get(r.source.id);
      if (row) placements.set(r.source.id, placeSource(row, markets, hub.withJobs.has(r.source.id) || r.source.lastFetchedAt !== null));
    }
  }
  const offers = grouped ? catalogOffers(new Set(hub.catalog.map((r) => catalogKeyOf(r.atsType, r.atsToken))), markets) : [];
  return c.html(
    <SourceHubPage
      rows={shownRows(rows, show)}
      totals={hubTotals(rows, hub.walks, now)}
      show={show}
      fetchingEnabled={settings.fetchingEnabled}
      placements={placements}
      offers={offers}
      markets={markets}
      grouped={grouped}
    />,
  );
});

/** Adds a catalog source on the person's press: probed, then on, and theirs from then on (ADR 1056). */
sourceHubRoute.post('/sources/catalog/add', async (c) => {
  const form = await c.req.parseBody();
  const def = installableDefinitions().find((d) => d.catalogKey === form.key);
  if (!def?.install || def.keyed) return flashRedirect(SOURCES, 'err', t('sources.flash.noSource'));
  const split = def.catalogKey.indexOf(':');
  const atsType = def.catalogKey.slice(0, split) as AtsType;
  const atsToken = def.catalogKey.slice(split + 1);
  const probe = await probeAts(atsType, atsToken, { keys: await getSourceKeys() });
  if (!probe.ok) return flashRedirect(SOURCES, 'err', t('companies.flash.probeFailed', { reason: probe.error ?? t('companies.flash.noReason') }));
  try {
    await prisma.company.create({
      data: { name: def.install.name, atsType, atsToken, careerUrl: def.install.careerUrl, active: true, catalogKey: def.catalogKey, sourceOrigin: 'manual', manualOverride: true },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return flashRedirect(SOURCES, 'err', t('sources.flash.alreadyListed', { name: def.install.name }));
  }
  return flashRedirect(SOURCES, 'ok', t('companies.flash.enabled', { name: def.install.name }));
});

/** A pinned source is kept and read whatever the searches say. */
sourceHubRoute.post('/sources/:id/pin', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const form = await c.req.parseBody();
  const { count } = await prisma.company.updateMany({ where: { id }, data: { pinned: form.pinned === '1' } });
  if (count === 0) return c.notFound();
  return flashRedirect(SOURCES, 'ok', t(form.pinned === '1' ? 'sourceGeo.flash.pinned' : 'sourceGeo.flash.unpinned'));
});

sourceHubRoute.get('/sources/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const now = new Date();
  const detail = await loadSourceDetail(id, now);
  if (!detail) return c.notFound();
  return c.html(<SourceDetailPage detail={detail} row={sourceRow(detail.source, detail.ticks, detail.counts, now)} />);
});
