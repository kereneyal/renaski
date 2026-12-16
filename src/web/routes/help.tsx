/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { prisma } from '../../db';
import { getAiEngineEnv } from '../../ai-runtime';
import { getSettings } from '../../settings';
import { getActiveProfile } from '../../profiles';
import { isBlankProfile } from '../../profile-guards';
import { aiEngineOrder, parseAiEngineConfig } from '../../ai-engine';
import { placeSet } from '../welcome-steps';
import { guideById, GUIDES } from '../help/guides';
import { filterGuides, isGuideCategory } from '../help/help-search';
import { gettingStartedItems, startProgress, type StartState } from '../help/getting-started';
import { GuidePage, HelpCenterPage } from '../pages/help';

/**
 * The Help Center 2.0. Read-only and cheap: the Getting Started checklist
 * reads feature-state with a couple of counts and no engine probe, so opening
 * Help spawns no process (as Today avoids welcome-facts).
 */
export const helpRoute = new Hono();

async function startState(): Promise<StartState> {
  const [settings, profile, jobCount, scoredCount] = await Promise.all([
    getSettings(),
    getActiveProfile(),
    prisma.job.count(),
    prisma.job.count({ where: { fitScore: { not: null } } }),
  ]);
  return {
    aiConfigured: aiEngineOrder(parseAiEngineConfig(settings.aiEngine), getAiEngineEnv().provider).length > 0,
    profileReady: profile !== null && !isBlankProfile(profile),
    placeSet: placeSet(profile),
    jobsFetched: jobCount > 0,
    matchesReviewed: scoredCount > 0,
    setupComplete: settings.setupCompletedAt !== null,
  };
}

helpRoute.get('/help', async (c) => {
  const query = (c.req.query('q') ?? '').slice(0, 100);
  const rawCategory = c.req.query('category');
  const category = isGuideCategory(rawCategory) ? rawCategory : undefined;
  const searching = query.trim().length > 0;
  const results = searching ? filterGuides(GUIDES, { query, category }) : null;
  const items = gettingStartedItems(await startState());
  return c.html(
    <HelpCenterPage
      query={query}
      category={category}
      results={results}
      items={items}
      progress={startProgress(items)}
    />,
  );
});

helpRoute.get('/help/:id', (c) => {
  const guide = guideById(c.req.param('id'));
  if (!guide) return c.redirect('/help');
  return c.html(<GuidePage guide={guide} />);
});
