import { CronRunStatus, type Profile } from '../generated/prisma/client';
import { prisma } from '../db';
import { getAiEngineEnv, probeAiProviders, type AiProviderStatus } from '../ai-runtime';
import { aiEngineOrder, parseAiEngineConfig, type AiProviderId } from '../ai-engine';
import { getSettings, type AppSettingsView } from '../settings';
import { getActiveProfile } from '../profiles';
import { isBlankProfile } from '../profile-guards';
import type { SourceSuggestion } from '../starter-packs/suggest';
import { currentSuggestions } from './source-suggestions';
import { isCompletedOnboardingSearch, placeSet, type WelcomeFacts } from './welcome-steps';
import { t } from '../i18n/t';

/*
 * Gathers what the wizard derives its steps from (welcome-steps.ts) — shared
 * by /welcome and the Overview's "Finish setup" chip. The engine probe is
 * cached for a minute inside probeAiProviders, so the 30 s Overview refresh
 * does not spawn CLI processes every time.
 */

export interface WelcomeContext {
  facts: WelcomeFacts;
  settings: AppSettingsView;
  statuses: Record<AiProviderId, AiProviderStatus>;
  profile: Profile | null;
  /** What the sources step lists (#148). */
  suggestions: SourceSuggestion[];
}

export async function loadWelcomeContext(): Promise<WelcomeContext> {
  const [settings, probed, profile, jobCount, scoredCount, recentRuns, sourcesOn, suggestions] = await Promise.all([
    getSettings(),
    probeAiProviders(),
    getActiveProfile(),
    prisma.job.count(),
    prisma.job.count({ where: { fitScore: { not: null } } }),
    prisma.cronRun.findMany({
      where: { name: 'fetch-now', status: CronRunStatus.OK },
      orderBy: { startedAt: 'desc' },
      take: 20,
      select: { stats: true },
    }),
    prisma.company.count({ where: { active: true } }),
    currentSuggestions(),
  ]);
  const searchAttempted = recentRuns.some((r) => isCompletedOnboardingSearch(r.stats));
  // Ollama answering on its default address is an offer — the "A model on
  // this computer" card — until the local engine is in the list: counted as
  // connected, setup would call AI ready while nothing would call it.
  const order = aiEngineOrder(parseAiEngineConfig(settings.aiEngine), getAiEngineEnv().provider);
  const statuses =
    probed.local_api.ok && !order.includes('local_api')
      ? { ...probed, local_api: { ok: false, detail: t('welcome.ai.notInList', { detail: probed.local_api.detail }) } }
      : probed;
  return {
    settings,
    statuses,
    profile,
    suggestions,
    facts: {
      aiReady: Object.values(statuses).some((s) => s.ok),
      jobCount,
      searchAttempted,
      profileReady: profile !== null && !isBlankProfile(profile),
      placeSet: placeSet(profile),
      sourcesOn,
      confirmedAchievements: 0,
      skipped: settings.welcomeSkipped,
      routineSet: settings.schedule !== null,
      scoredCount,
      setupCompletedAt: settings.setupCompletedAt,
    },
  };
}
