import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CronRunStatus } from './generated/prisma/client';
import { config } from './config';
import { isDiscordWebhookUrl } from './notify/discord';
import { prisma } from './db';
import { logger } from './logger';
import { APP_ROOT } from './app-root';
import { desktopMode } from './local/desktop-mode';
import { schemaMethod } from './local/desktop-migrate-policy';
import { applyServerSchema, checkDesktopSchema } from './migrate-start';
import { scoringEngineReady } from './ai-runtime';
import { runSeed } from './seed';
import { afterSearchChange } from './source-catalog/store';
import { fillEmployerKeys } from './jobs/employer-store';
import { unlinkOtherRoles } from './jobs/cross-listing-store';
import { fillUnnamedModels } from './ai-ledger';
import { moveSecretsOutOfDatabase } from './secrets/migrate';
import { moveTargetSecretsOutOfDatabase } from './secrets/targets';
import {
  addNotificationTarget,
  getSettings,
  listNotificationTargets,
  setTelegramEnabled,
} from './settings';
import { createProfile, listProfiles, setActiveProfile } from './profiles';

export async function init(): Promise<void> {
  await applySchema();

  logger.info('init: pinging database');
  await prisma.$queryRaw`SELECT 1`;

  await failInterruptedCronRuns();
  // ADR 1002: before anything reads a key. A failure stops the boot rather
  // than run with credentials left in the database.
  await moveSecretsOutOfDatabase();
  const movedTargets = await moveTargetSecretsOutOfDatabase();
  if (movedTargets > 0) logger.info({ targets: movedTargets }, 'init: alert channel secrets moved to the secret store');

  logger.info('init: seeding companies');
  const seeded = await runSeed();
  logger.info(seeded, 'init: seed complete');

  await bootstrapDefaultProfile();
  await bootstrapTargetsFromEnv();
  // ADR 1056: after the profile exists. A failure leaves the rows as they are, and the next change of searches tries again.
  await afterSearchChange('boot');
  // ADR 0056, once per install: a failure leaves the flag unset, so the next
  // boot tries again, and the worker starts either way.
  await fillEmployerKeys().catch((err: unknown) => logger.warn({ err }, 'init: employer keys not filled; the next boot tries again'));
  await unlinkOtherRoles().catch((err: unknown) => logger.warn({ err }, 'init: cross-listings not checked; the next boot tries again'));
  await fillUnnamedModels().catch((err: unknown) => logger.warn({ err }, 'init: unnamed AI calls not filled; the next boot tries again'));
  // ADR 1064, B8: said once a boot, where an upgrade from the old fallback is first noticed.
  if (!(await scoringEngineReady().catch(() => true))) {
    logger.warn('init: no AI engine can run here, so nothing is scored or written by AI. Renaski no longer falls back to Claude Code on its own; enable an engine on Settings → AI & costs');
  }
}

/**
 * A RUNNING CronRun at worker boot is a run the previous process died
 * under (issue #18) — only this process starts cron jobs, so nothing can
 * legitimately be RUNNING before registerCron. The one near-miss is a
 * web-owned reclassify-all in flight during a worker restart; its final
 * update still lands and overwrites this verdict.
 */
async function failInterruptedCronRuns(): Promise<void> {
  const stale = await prisma.cronRun.updateMany({
    where: { status: CronRunStatus.RUNNING },
    data: {
      status: CronRunStatus.FAILED,
      finishedAt: new Date(),
      errorMessage: 'interrupted',
    },
  });
  if (stale.count > 0) {
    logger.warn({ count: stale.count }, 'init: marked interrupted cron runs FAILED');
  }
}

/**
 * On first boot, if no Profile exists, seed a blank starter profile with
 * only stack-neutral defaults, pulling MIN_FIT_SCORE / MIN_SALARY_USD from
 * .env. The user shapes it on /settings → Searches — fastest via
 * "Fill from a resume". After this, the /settings page is the source of truth.
 */
async function bootstrapDefaultProfile(): Promise<void> {
  const existing = await listProfiles();
  if (existing.length > 0) return;

  const profile = await createProfile({
    name: 'My profile',
    stackRequired: [],
    roleTypes: [],
    stackNiceToHave: [],
    stackExclude: [
      'junior',
      'intern',
      'internship',
      'entry-level',
      'entry level',
      'apprentice',
    ],
    notes: null,
    seniority: [],
    resumeId: null,
    countries: [],
    regions: [],
    workplace: ['REMOTE'],
    residence: null,
    relocation: 'no',
    onsiteCities: [],
    minSalaryUsd: config.MIN_SALARY_USD,
    minSalaryAmount: config.MIN_SALARY_USD,
    minSalaryCurrency: 'USD',
    minSalaryPeriod: 'year',
    dealBreakers: [],
    // The recommended mode; a search with no title yet admits everything, as a blank one always has.
    titleMatching: 'strict',
    titleIds: [],
    titleVariationsOff: [],
    titleVariationsOn: [],
    titleVariationsExtra: [],
    titleCatalogVersion: 0,
    minFitScore: config.MIN_FIT_SCORE,
    notificationTargetId: null,
    priorityRules: [],
  });
  await setActiveProfile(profile.id);
  logger.info(
    { profileId: profile.id, name: profile.name },
    'init: bootstrapped default profile; manage via /settings',
  );
}

/**
 * On first boot, if .env names a Telegram bot + chat or a Discord webhook and
 * the settings table has no targets yet, import them and enable alerts. After
 * this, .env values are no longer consulted at runtime — the dashboard /
 * Settings page is the source of truth (ADR 0041).
 */
async function bootstrapTargetsFromEnv(): Promise<void> {
  const existing = await listNotificationTargets();
  if (existing.length > 0) return;
  let added = 0;
  if (config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID) {
    // Null = another boot of the same compose stack got there first.
    const target = await addNotificationTarget({
      kind: 'TELEGRAM',
      name: 'from .env',
      botToken: config.TELEGRAM_BOT_TOKEN,
      chatId: config.TELEGRAM_CHAT_ID,
    });
    if (target) added++;
  }
  if (config.DISCORD_WEBHOOK_URL) {
    if (isDiscordWebhookUrl(config.DISCORD_WEBHOOK_URL)) {
      const target = await addNotificationTarget({ kind: 'DISCORD', name: 'Discord from .env', webhookUrl: config.DISCORD_WEBHOOK_URL });
      if (target) added++;
    } else {
      logger.warn('init: DISCORD_WEBHOOK_URL is not a Discord webhook URL; ignored');
    }
  }
  if (added === 0) return;
  const settings = await getSettings();
  if (!settings.telegramEnabled) {
    await setTelegramEnabled(true);
  }
  logger.info({ added }, 'init: bootstrapped notification targets from .env; manage via /settings now');
}

/**
 * The tables this release expects, created or brought up to date — every boot, and `npm run db:import` before the rows go in.
 * Always the migration runner (ADR 1071), never Prisma's CLI, `db push` or a schema engine, and no fallback to them:
 *   - desktop mode (ADR 1068): the launcher already applied the migrations after its guard and its checked copy; here
 *     the runner only checks, and anything left to apply or refused stops the boot;
 *   - every other start (`npm start`, Docker, a dev worker): the runner applies, under `SERVER_POLICY`
 *     (`src/migrate-start.ts`); a failure or a kill stops the start before anything else runs.
 * A folder without migrations stops the start in every mode.
 */
export async function applySchema(): Promise<void> {
  // The install's own migrations, wherever the process was started (ADR 1064, B2).
  const migrationsDir = join(APP_ROOT, 'prisma', 'migrations');
  const method = schemaMethod(desktopMode(process.env), existsSync(migrationsDir));
  const databaseUrl = process.env.DATABASE_URL ?? '';
  if (method === 'refuse') throw new Error('init: this install carries no migrations folder; it does not open your data');
  if (method === 'runner-check') return checkDesktopSchema({ databaseUrl, migrationsDir });
  await applyServerSchema({ databaseUrl, migrationsDir });
}
