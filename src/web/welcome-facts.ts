import type { Profile } from '../generated/prisma/client';
import { prisma } from '../db';
import { getAiEngineEnv, probeAiProviders, type AiProviderStatus } from '../ai-runtime';
import { aiEngineOrder, parseAiEngineConfig, type AiProviderId } from '../ai-engine';
import { getSettings, type AppSettingsView } from '../settings';
import { getActiveProfile } from '../profiles';
import { isBlankProfile } from '../profile-guards';
import type { SourceSuggestion } from '../starter-packs/suggest';
import { currentSuggestions, waitingSuggestions } from './source-suggestions';
import { CAREER_STEP_KINDS, placeSet, type WelcomeFacts } from './welcome-steps';
import { EVIDENCE_LEVELS, isAchievedResult } from '../career/model';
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
  const [settings, probed, profile, jobCount, scoredCount, suggestions, career] = await Promise.all([
    getSettings(),
    probeAiProviders(),
    getActiveProfile(),
    prisma.job.count(),
    prisma.job.count({ where: { fitScore: { not: null } } }),
    currentSuggestions(),
    careerCounts(),
  ]);
  // Ollama answering on its default address is an offer — the "A model on
  // this computer" card — until the local engine is in the list: counted as
  // connected, setup would call step 1 done while nothing would call it.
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
      profileReady: profile !== null && !isBlankProfile(profile),
      placeSet: placeSet(profile),
      confirmedAchievements: career.confirmed,
      achievementsWaiting: career.waiting,
      skipped: settings.welcomeSkipped,
      routineSet: settings.schedule !== null,
      scoredCount,
      sourcesWaiting: waitingSuggestions(suggestions).length,
      setupCompletedAt: settings.setupCompletedAt,
    },
  };
}


/** The latest Career Master version's achieved-result items the step offers: confirmed, and still drafts. */
async function careerCounts(): Promise<{ confirmed: number; waiting: number }> {
  const latest = await prisma.careerSource.findFirst({ orderBy: { version: 'desc' }, select: { id: true } });
  if (!latest) return { confirmed: 0, waiting: 0 };
  const groups = await prisma.careerItem.groupBy({
    by: ['status'],
    where: {
      sourceId: latest.id,
      kind: { in: [...CAREER_STEP_KINDS] },
      evidenceLevel: { in: EVIDENCE_LEVELS.filter(isAchievedResult) },
    },
    _count: { _all: true },
  });
  const count = (status: string): number => groups.find((g) => g.status === status)?._count._all ?? 0;
  return { confirmed: count('confirmed'), waiting: count('draft') };
}
