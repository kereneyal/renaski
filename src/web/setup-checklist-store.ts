import { prisma } from '../db';
import { getAiKeys, type AppSettingsView } from '../settings';
import { gmailConnectionStatus } from '../mail/gmail-connection';
import { readImportSettings } from '../mail/gmail-import-store';
import { buildSetupChecklist, type SetupChecklistView } from './setup-checklist';

/**
 * Loads the optional post-onboarding checklist for Today without coupling
 * routes/today.tsx to mail or AI runtime probes.
 */
export async function loadSetupChecklist(settings: AppSettingsView): Promise<SetupChecklistView | null> {
  if (settings.setupCompletedAt === null || settings.welcomeSkipped.includes('checklist')) {
    return null;
  }
  const [resumeCount, careerCount, aiKeys, mailConn, mailImport] = await Promise.all([
    prisma.resume.count({ where: { hidden: false } }),
    prisma.careerItem.count({ where: { status: 'confirmed' } }),
    getAiKeys(),
    gmailConnectionStatus().catch(() => ({ connected: false })),
    readImportSettings().catch(() => ({ settings: { consent: null, allowlist: { senders: [], domains: [] } } })),
  ]);
  return buildSetupChecklist({
    setupCompleted: true,
    dismissed: false,
    hasResume: resumeCount > 0,
    aiReady: settings.aiEngine !== null || Object.keys(aiKeys).length > 0,
    gmailConnected: mailConn.connected,
    gmailAutoImport: mailImport.settings.consent !== null && mailImport.settings.allowlist.senders.length > 0,
    hasCareerAchievements: careerCount > 0,
    routineSet: settings.schedule !== null,
    notificationsSet: settings.telegramEnabled,
  });
}
