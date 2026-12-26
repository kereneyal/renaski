import type { MessageKey } from '../i18n/catalog';

export type ChecklistKey = 'resume' | 'ai' | 'gmail' | 'gmailAuto' | 'career' | 'schedule' | 'notifications';

export interface ChecklistFacts {
  setupCompleted: boolean;
  dismissed: boolean;
  hasResume: boolean;
  aiReady: boolean;
  gmailConnected: boolean;
  gmailAutoImport: boolean;
  hasCareerAchievements: boolean;
  routineSet: boolean;
  notificationsSet: boolean;
}

export interface ChecklistItem {
  key: ChecklistKey;
  labelKey: MessageKey;
  href: string;
  done: boolean;
}

export interface SetupChecklistView {
  next: ChecklistItem;
  items: ChecklistItem[];
}

export function buildSetupChecklist(f: ChecklistFacts): SetupChecklistView | null {
  if (!f.setupCompleted || f.dismissed) return null;
  const items: ChecklistItem[] = [
    { key: 'resume', labelKey: 'qs.checklist.resume', href: '/resumes', done: f.hasResume },
    { key: 'ai', labelKey: 'qs.checklist.ai', href: '/welcome?step=ai', done: f.aiReady },
    { key: 'gmail', labelKey: 'qs.checklist.gmail', href: '/settings?tab=mail', done: f.gmailConnected },
    { key: 'gmailAuto', labelKey: 'qs.checklist.gmailAuto', href: '/settings?tab=mail', done: f.gmailAutoImport },
    { key: 'career', labelKey: 'qs.checklist.career', href: '/career', done: f.hasCareerAchievements },
    { key: 'schedule', labelKey: 'qs.checklist.schedule', href: '/settings?tab=profile#schedule', done: f.routineSet },
    { key: 'notifications', labelKey: 'qs.checklist.notifications', href: '/settings?tab=notifications', done: f.notificationsSet },
  ];
  const next = items.find((i) => !i.done);
  if (!next) return null;
  return { next, items };
}
