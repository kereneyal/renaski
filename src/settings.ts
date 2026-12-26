import { DEFAULT_DISMISSED_DAYS } from './backup/lifecycle';
import { parseNoticePrefs, type NoticePrefs } from './notifications/model';
import { AtsType } from './generated/prisma/client';
import type { Prisma, NotificationTarget } from './generated/prisma/client';
import { isUniqueViolation, prisma } from './db';
import { forgetTargetSecret, storeTargetSecret, withTargetSecrets } from './secrets/targets';
import { fingerprint } from './secrets/fingerprint';
import { logger } from './logger';
import { recordEvent } from './audit/store';
import type { EventInput } from './audit/event';
import type { AiEngineConfig } from './ai-engine';
import { parseAiKeys, type AiKeyProviderId, type AiKeys } from './ai-keys';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from './secrets/vault';
import { parseSourceKeys, type KeyedSource, type SourceKeyField, type SourceKeys } from './source-keys';
import { parsePackSettings, type PackSettings } from './pack/settings';
import { readFitWeights, type FitWeights } from './fit/weighted';
import { parseSchedule, type Schedule } from './user-schedule';
import type { UpdateState } from './update-status';
import { config } from './config';
import { readAdaptiveSettings, type AdaptiveSettings } from './adaptive-ai/activation';
import { isLocale, languageKeptAtSetup, type Locale } from './i18n/locale';
import { t } from './i18n/t';
import { telegramFailure, telegramReason, type TelegramFailure } from './notify/telegram-check';
import { defaultGmailScanConfig, GmailScanConfigSchema, type GmailScanConfig } from './mail/gmail-config';
import { parseTelemetryConsent, type TelemetryConsentState } from './telemetry/consent';

export const SETTINGS_ID = 1;
const TELEGRAM_API = 'https://api.telegram.org';
const TELEGRAM_TIMEOUT_MS = 10_000;

export type ClassifierMode = 'single' | 'two_stage';

export interface AppSettingsView {
  telegramEnabled: boolean;
  classifierMode: ClassifierMode;
  applicationTrackingEnabled: boolean;
  staleApplicationsDigestEnabled: boolean;
  hnParserEnabled: boolean;
  disabledSources: string[];
  discoveryEnabled: boolean;
  fetchingEnabled: boolean;
  /** ADR 1079: score what automatic runs store with AI; off on a new install. */
  autoScoring: boolean;
  /** One digest line when a source crosses the failure streak (ADR 0019). */
  sourceHealthAlerts: boolean;
  /** Raw AppSettings.aiEngine JSON — parse with parseAiEngineConfig. */
  aiEngine: unknown;
  /** ADR 0055: the monthly ceiling on billed AI money, in cents; null = none. */
  aiBudgetCents: number | null;
  /** TASKS N9: look for a newer release once a week; off by default. */
  updateCheck: boolean;
  /** ADR 1056: as stored; read through source-catalog/rollout.ts:parseRolloutStage. */
  sourceRollout: string;
  sourceDeclined: string[];
  /** The last release the check saw, and when; null until it has looked. */
  latestVersion: string | null;
  latestCheckedAt: Date | null;
  /** The update check's interval and its last answer (update-status.ts:readUpdateState). */
  updateState: unknown;
  /** TASKS S1: the OpenAI-compatible engine's server; null = OPENAI_BASE_URL from .env. */
  openAiBaseUrl: string | null;
  /** ADR 0057: the local engine's Ollama root (null = OLLAMA_URL) and its context window (null = the default). */
  localAiUrl: string | null;
  localContextTokens: number | null;
  /** ADR 0056: turn postings away at a company applied to in the last N days; null = off. */
  reapplyDays: number | null;
  /** When init.ts gave the older rows their employer keys; null = not yet. */
  employersFilledAt: Date | null;
  /** Raw AppSettings.pack JSON — parse with parsePackSettings (ADR 0063). */
  pack: unknown;
  /** #487: the address the dashboard is opened at, for links in messages; null = none. */
  dashboardUrl: string | null;
  /** Raw AppSettings.coverAngles JSON — parse with readCoverAngles. */
  coverAngles: unknown;
  /** Raw AppSettings.pipelineStages JSON — parse with parseStageConfig (ADR 0025). */
  pipelineStages: unknown;
  /** Raw AppSettings.schedule JSON — parse with parseSchedule (TASKS §16). */
  schedule: unknown;
  /** ADR 1038: the non-secret Gmail search and bounded read settings. */
  gmailScan: unknown;
  /** NULL until the first-run wizard finishes or is skipped — `/` redirects to /welcome meanwhile. */
  setupCompletedAt: Date | null;
  /** The wizard steps the person skipped (welcome-steps.ts:SKIPPABLE_STEPS); unchecked strings. */
  welcomeSkipped: string[];
  /** TASKS §19 (ADR 0049): the Screening section exists only while this is on. */
  employerMode: boolean;
  /** How long a screening and its applicant files are kept (ADR 0048). */
  screeningRetentionDays: number;
  /** ADR 0061: the interface's language; null = never chosen (English, the browser's offered once). */
  locale: Locale | null;
  updatedAt: Date;
}

/**
 * Creates the singleton AppSettings row if it is missing. Callers that reach
 * for it with raw SQL — an atomic `jsonb_set`, a `FOR UPDATE` lock — need the
 * row to exist first: an UPDATE or a lock over nothing is a silent no-op.
 */
async function ensureSettingsRow(): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID },
  });
}

/**
 * Run a write that has to be the only one of its kind in flight (issue #70).
 *
 * Some invariants are about a SET of rows, not one of them: at most eight
 * searches running, exactly one default resume, exactly one scratch resume,
 * the primary search not deleted from under the tab that is switching it.
 * Counting and then writing is check-then-act — two tabs both read the old
 * count and both pass — and a transaction alone does not fix it, because at
 * Read Committed each one counts inside its own snapshot. Locking the rows
 * that were counted cannot help either: it cannot see a row that appeared
 * while we waited.
 *
 * So every such writer queues on the one row that stands for global state,
 * and the loser reads again after the winner has committed.
 */
export async function withGlobalWriteLock<T>(
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  await ensureSettingsRow();
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM app_settings WHERE id = ${SETTINGS_ID} FOR UPDATE`;
      return run(tx);
    },
    // The wait for the lock is spent INSIDE the transaction, so it counts
    // against this budget. Prisma's default of 5 s was set when one caller
    // held the row for a few queries; a resume upload writes its bytes under
    // it now, and a waiter should queue rather than fail.
    { timeout: LOCK_TIMEOUT_MS },
  );
}

const LOCK_TIMEOUT_MS = 20_000;

/** ADR 1079: the person's own choice, from Settings or setup's routine step; nothing else writes it. */
export async function setAutoScoring(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { autoScoring: enabled },
    create: { id: SETTINGS_ID, autoScoring: enabled },
  });
  logger.info({ enabled }, enabled ? 'settings: automatic AI scoring on' : 'settings: automatic AI scoring off');
}

/**
 * Returns the singleton AppSettings row, creating it with defaults if missing.
 */
export async function getSettings(): Promise<AppSettingsView> {
  const row = await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID },
  });
  return {
    telegramEnabled: row.telegramEnabled,
    classifierMode: normaliseClassifierMode(row.classifierMode),
    applicationTrackingEnabled: row.applicationTrackingEnabled,
    staleApplicationsDigestEnabled: row.staleApplicationsDigestEnabled,
    hnParserEnabled: row.hnParserEnabled,
    disabledSources: row.disabledSources,
    discoveryEnabled: row.discoveryEnabled,
    fetchingEnabled: row.fetchingEnabled,
    autoScoring: row.autoScoring,
    sourceHealthAlerts: row.sourceHealthAlerts,
    aiEngine: row.aiEngine,
    aiBudgetCents: row.aiBudgetCents,
    updateCheck: row.updateCheck,
    sourceRollout: row.sourceRollout,
    sourceDeclined: row.sourceDeclined,
    latestVersion: row.latestVersion,
    latestCheckedAt: row.latestCheckedAt,
    updateState: row.updateState,
    openAiBaseUrl: row.openAiBaseUrl,
    localAiUrl: row.localAiUrl,
    localContextTokens: row.localContextTokens,
    reapplyDays: row.reapplyDays,
    employersFilledAt: row.employersFilledAt,
    pack: row.pack,
    dashboardUrl: row.dashboardUrl,
    coverAngles: row.coverAngles,
    pipelineStages: row.pipelineStages,
    schedule: row.schedule,
    gmailScan: row.gmailScan,
    setupCompletedAt: row.setupCompletedAt,
    welcomeSkipped: row.welcomeSkipped,
    employerMode: row.employerMode,
    screeningRetentionDays: row.screeningRetentionDays,
    locale: storedLocale(row.locale),
    updatedAt: row.updatedAt,
  };
}

/** A code this build knows, or null: a language a later release added reads as "never chosen" after a rollback. */
function storedLocale(value: string | null): Locale | null {
  return isLocale(value) ? value : null;
}

/**
 * This install's identity (docs/scale-plan.md §2). Read at worker boot to
 * pick the cron minute; deliberately outside AppSettingsView, because
 * nothing renders it and nothing else has any business with it.
 */
export async function getInstanceId(): Promise<string> {
  const row = await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID },
    select: { instanceId: true },
  });
  return row.instanceId;
}

/** Records that the person skipped one wizard step; it then counts as done. Idempotent. */
export async function skipWelcomeStep(step: string): Promise<void> {
  const row = await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID },
    select: { welcomeSkipped: true },
  });
  if (row.welcomeSkipped.includes(step)) return;
  await prisma.appSettings.update({ where: { id: SETTINGS_ID }, data: { welcomeSkipped: { push: step } } });
}

/**
 * Marks the first-run wizard as finished (or skipped); `/` stops redirecting.
 * `shownIn` is the language the wizard was read in: with none chosen yet it
 * becomes the choice, so the interface does not turn English the moment setup
 * ends (ADR 0061) — unless it was English, which chose nothing
 * (`locale.ts:languageKeptAtSetup`, #355). A language already chosen is left alone.
 */
export async function setSetupCompleted(shownIn: Locale): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { setupCompletedAt: new Date() },
    create: { id: SETTINGS_ID, setupCompletedAt: new Date() },
  });
  const kept = languageKeptAtSetup(shownIn);
  if (kept) await prisma.appSettings.updateMany({ where: { id: SETTINGS_ID, locale: null }, data: { locale: kept } });
  logger.info('settings: setup marked complete');
}

/**
 * What every page is written in: the zone of its dates, the stored language
 * and whether setup is done (web/language.ts turns the last two into the
 * language of the request). One read per request.
 */
export async function getDisplaySettings(): Promise<{ timezone: string; locale: Locale | null; setupCompleted: boolean }> {
  const row = await prisma.appSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { schedule: true, locale: true, setupCompletedAt: true },
  });
  return {
    timezone: parseSchedule(row?.schedule ?? null, config.TZ).timezone,
    locale: storedLocale(row?.locale ?? null),
    // No row yet is a first run: init.ts has not seeded, and the wizard is what comes next.
    setupCompleted: row ? row.setupCompletedAt !== null : false,
  };
}

/** ADR 0061: the interface's language, chosen in the menu or on Settings → General. */
export async function setLocale(locale: Locale): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { locale },
    create: { id: SETTINGS_ID, locale },
  });
  logger.info({ locale }, 'settings: language set');
}

/**
 * Standing cover-letter angle inputs (F8.1) — written on every generation,
 * prefilled into the card on every job page, so the user types them once.
 */
export async function setCoverAngles(angles: {
  whyCompany?: string;
  problem?: string;
  approach?: string;
  notes?: string;
}): Promise<void> {
  const value = JSON.parse(JSON.stringify(angles)) as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { coverAngles: value },
    create: { id: SETTINGS_ID, coverAngles: value },
  });
}

/** The board's work columns (ADR 0025) — always a full, validated list. */
export async function setPipelineStages(
  stages: { key: string; label: string }[],
): Promise<void> {
  const value = JSON.parse(JSON.stringify(stages)) as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { pipelineStages: value },
    create: { id: SETTINGS_ID, pipelineStages: value },
  });
}

export async function setAiEngineConfig(engine: AiEngineConfig): Promise<void> {
  const value = engine as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { aiEngine: value },
    create: { id: SETTINGS_ID, aiEngine: value },
  });
  logger.info({ engine }, 'settings: ai engine updated');
}

/**
 * The pasted per-engine credentials (ADR 0027, moved out of the database by
 * ADR 1002). Deliberately NOT part of AppSettingsView: a secret is only ever
 * read by the code that is about to use it, so an ordinary settings read can
 * never carry one into a log line or a rendered page.
 */
export async function getAiKeys(): Promise<AiKeys> {
  return parseAiKeys(await readSecretJson(SECRET_ACCOUNTS.aiKeys));
}

/** Stores a pasted key in the secret store, or removes it when `key` is blank. Logs the engine only. */
export async function setAiKey(id: AiKeyProviderId, key: string): Promise<void> {
  const value = key.trim();
  await updateSecretJson(SECRET_ACCOUNTS.aiKeys, (keys) => {
    if (value.length === 0) delete keys[id];
    else keys[id] = value;
    return keys;
  });
  logger.info({ provider: id, stored: value.length > 0 }, 'settings: ai key updated');
  await recordEvent({ actor: 'user', action: value.length > 0 ? 'secret.set' : 'secret.removed', entityType: 'ai-key', entityId: id });
}

/** The keyed sources' credentials (ADR 0034) — same rules as getAiKeys: read only by the code about to use them. */
export async function getSourceKeys(): Promise<SourceKeys> {
  return parseSourceKeys(await readSecretJson(SECRET_ACCOUNTS.sourceKeys));
}

/** Stores one field of one source's credential, or removes it when blank. */
export async function setSourceKey(source: KeyedSource, field: SourceKeyField, value: string): Promise<void> {
  const secret = value.trim();
  await updateSecretJson(SECRET_ACCOUNTS.sourceKeys, (keys) => {
    const held = keys[source];
    const fields: Record<string, unknown> = held && typeof held === 'object' ? { ...(held as Record<string, unknown>) } : {};
    if (secret.length === 0) delete fields[field];
    else fields[field] = secret;
    if (Object.keys(fields).length === 0) delete keys[source];
    else keys[source] = fields;
    return keys;
  });
  logger.info({ source, field, stored: secret.length > 0 }, 'settings: source key updated');
  await recordEvent({ actor: 'user', action: secret.length > 0 ? 'secret.set' : 'secret.removed', entityType: 'source-key', entityId: `${source}.${field}` });
}

/**
 * The schedule as the gate wants it: parsed, with `config.TZ` standing in for
 * a zone the user never chose. One read per heartbeat, so a change on
 * /settings takes effect on the next one (gotcha 9).
 */
export async function getSchedule(): Promise<Schedule> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { schedule: true } });
  return parseSchedule(row?.schedule ?? null, config.TZ);
}

/** Stores the whole object — a schedule is only ever edited as one form. */
export async function setSchedule(schedule: Schedule): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { schedule },
    create: { id: SETTINGS_ID, schedule },
  });
  logger.info({ schedule }, 'settings: schedule updated');
}

/** Gmail's query and cap are ordinary local preferences; credentials stay in the secret store. */
export async function getGmailScanConfig(): Promise<GmailScanConfig> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { gmailScan: true } });
  const parsed = GmailScanConfigSchema.safeParse(row?.gmailScan);
  return parsed.success ? parsed.data : defaultGmailScanConfig();
}

/** Saves the person's settings. The first-manual-scan marker is kept as it was: the form never sets it. */
export async function setGmailScanConfig(value: GmailScanConfig): Promise<void> {
  const current = await getGmailScanConfig();
  const config = GmailScanConfigSchema.parse({ ...value, manualScanOkAt: current.manualScanOkAt });
  await writeGmailScanConfig(config);
}

/** Records that a manual scan just finished OK. This is what allows the automatic read to start. */
export async function markGmailManualScanOk(now: Date): Promise<void> {
  const current = await getGmailScanConfig();
  await writeGmailScanConfig(GmailScanConfigSchema.parse({ ...current, manualScanOkAt: now.toISOString() }));
}

async function writeGmailScanConfig(config: GmailScanConfig): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { gmailScan: config },
    create: { id: SETTINGS_ID, gmailScan: config },
  });
  logger.info({ enabled: config.query.length > 0, maxMessages: config.maxMessages, dailyEnabled: config.dailyEnabled }, 'settings: Gmail scan updated');
}

// Shared serialization queue for notification settings and token operations
let notifySettingsQueue: Promise<unknown> = Promise.resolve();

export function setTelegramEnabled(enabled: boolean): Promise<void> {
  const run = notifySettingsQueue.then(async () => {
    await prisma.appSettings.upsert({
      where: { id: SETTINGS_ID },
      update: { telegramEnabled: enabled },
      create: { id: SETTINGS_ID, telegramEnabled: enabled },
    });
  });
  notifySettingsQueue = run.catch(() => undefined);
  return run;
}

/**
 * The monthly AI budget (ADR 0055). A new ceiling forgets the warnings this
 * month already sent: they were about the old one.
 */
export async function setAiBudgetCents(cents: number | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { aiBudgetCents: cents, aiBudgetAlerted: null },
    create: { id: SETTINGS_ID, aiBudgetCents: cents },
  });
  logger.info({ cents }, 'settings: AI budget set');
}

/** ADR 1060 phase 2: the adaptive engine's settings; off unless the person switched it on. */
export async function getAdaptiveAi(): Promise<AdaptiveSettings> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { adaptiveAi: true } });
  return readAdaptiveSettings(row?.adaptiveAi ?? null);
}

export async function setAdaptiveAi(next: AdaptiveSettings): Promise<void> {
  const value = next as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { adaptiveAi: value },
    create: { id: SETTINGS_ID, adaptiveAi: value },
  });
  logger.info({ enabled: next.enabled, mode: next.mode, consent: next.consent }, 'settings: adaptive AI set');
}

export async function setUpdateCheck(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { updateCheck: enabled },
    create: { id: SETTINGS_ID, updateCheck: enabled },
  });
}

/** ADR 1056: how far the source catalog acts on this install. */
export async function setSourceRollout(stage: string): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { sourceRollout: stage },
    create: { id: SETTINGS_ID, sourceRollout: stage },
  });
}

/** ADR 1056: a system source the person deleted is not created again. */
export async function declineSource(catalogKey: string): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { sourceDeclined: { push: catalogKey } },
    create: { id: SETTINGS_ID, sourceDeclined: [catalogKey] },
  });
}

/** TASKS S1: the OpenAI-compatible engine's server, or null for the .env one. The route checks the address. */
export async function setOpenAiBaseUrl(url: string | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { openAiBaseUrl: url },
    create: { id: SETTINGS_ID, openAiBaseUrl: url },
  });
  logger.info({ cleared: url === null }, 'settings: openai base url updated');
}

/** ADR 0057: the local engine's Ollama root, or null for OLLAMA_URL. The route checks the address. */
export async function setLocalAiUrl(url: string | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { localAiUrl: url },
    create: { id: SETTINGS_ID, localAiUrl: url },
  });
  logger.info({ cleared: url === null }, 'settings: local ai url updated');
}

/** When each engine's health was last reset (ai-provider-health.ts:readResetTimes reads it). */
export async function getAiHealthResetTimes(): Promise<unknown> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { aiHealthResetAt: true } });
  return row?.aiHealthResetAt ?? null;
}

/**
 * Marks an engine's earlier health observations as describing a setup that is
 * gone: its key or address changed, or the person says they fixed it. Only a
 * time is stored.
 */
export async function resetAiHealth(id: string, at = new Date()): Promise<void> {
  const current = await getAiHealthResetTimes();
  const times: Record<string, string> = {};
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    for (const [k, v] of Object.entries(current as Record<string, unknown>)) if (typeof v === 'string') times[k] = v;
  }
  times[id] = at.toISOString();
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { aiHealthResetAt: times },
    create: { id: SETTINGS_ID, aiHealthResetAt: times },
  });
}

/** ADR 0057: the local engine's context window in tokens, or null for the default. The route checks the choice. */
export async function setLocalContextTokens(tokens: number | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { localContextTokens: tokens },
    create: { id: SETTINGS_ID, localContextTokens: tokens },
  });
}

/** #487: the dashboard's address for links in messages, or null for none. The route checks the address. */
export async function setDashboardUrl(url: string | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { dashboardUrl: url },
    create: { id: SETTINGS_ID, dashboardUrl: url },
  });
  logger.info({ cleared: url === null }, 'settings: dashboard address updated');
}

/** The first name Today greets the person by, or null to read it off the resume. The route cleans it (web/greeting.ts). */
export async function setPreferredName(name: string | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { preferredName: name },
    create: { id: SETTINGS_ID, preferredName: name },
  });
  logger.info({ cleared: name === null }, 'settings: greeting name updated');
}

/** ADR 0056: the re-apply window in days, or null to switch it off. The route checks the choice. */
export async function setReapplyDays(days: number | null): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { reapplyDays: days },
    create: { id: SETTINGS_ID, reapplyDays: days },
  });
  logger.info({ days }, 'settings: re-apply window set');
}

/** ADR 1012: the approved weights of the six fit dimensions; the spec's until the person changes them. */
export async function getFitWeights(): Promise<FitWeights> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { fitWeights: true } });
  return readFitWeights(row?.fitWeights);
}

/** Only the executor of an approved scoring.weights.change calls this (src/fit/store.ts). */
export async function setFitWeights(weights: FitWeights): Promise<void> {
  const value = weights as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { fitWeights: value },
    create: { id: SETTINGS_ID, fitWeights: value },
  });
}

/** ADR 0063: what the person decided about application packs; off until they say otherwise. */
export async function getPackSettings(): Promise<PackSettings> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { pack: true } });
  return parsePackSettings(row?.pack);
}

export async function setPackSettings(pack: PackSettings): Promise<void> {
  const value = pack as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { pack: value },
    create: { id: SETTINGS_ID, pack: value },
  });
  logger.info({ enabled: pack.enabled, minFit: pack.minFit, dailyLimit: pack.dailyLimit }, 'settings: application packs set');
}

/** ADR 1026: which local notices the person wants; the defaults until they choose. */
export async function getNoticePrefs(): Promise<NoticePrefs> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { noticePrefs: true } });
  return parseNoticePrefs(row?.noticePrefs);
}

/** Stores the preferences; `notifications/store.ts:saveNoticePrefs` is the caller that also records the change. */
export async function setNoticePrefsValue(prefs: NoticePrefs): Promise<void> {
  const value = prefs as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { noticePrefs: value },
    create: { id: SETTINGS_ID, noticePrefs: value },
  });
}

/** init.ts filled the older rows' employer keys; it never runs again. */
export async function markEmployersFilled(at: Date): Promise<void> {
  await prisma.appSettings.update({ where: { id: SETTINGS_ID }, data: { employersFilledAt: at } });
}

/** What the update check saw: the latest release (null = none it could read) and when it looked. */
/** The update check's state (update-status.ts:UpdateState), written by update-check.ts and the interval form. */
export async function setUpdateState(state: UpdateState): Promise<void> {
  const value = state as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({ where: { id: SETTINGS_ID }, update: { updateState: value }, create: { id: SETTINGS_ID, updateState: value } });
}

export async function setLatestRelease(version: string | null, at: Date): Promise<void> {
  await prisma.appSettings.update({ where: { id: SETTINGS_ID }, data: { latestVersion: version, latestCheckedAt: at } });
}

export async function setClassifierMode(mode: ClassifierMode): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { classifierMode: mode },
    create: { id: SETTINGS_ID, classifierMode: mode },
  });
  logger.info({ mode }, 'settings: classifier mode set');
}

export async function setApplicationTrackingEnabled(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { applicationTrackingEnabled: enabled },
    create: { id: SETTINGS_ID, applicationTrackingEnabled: enabled },
  });
}

export async function setStaleApplicationsDigestEnabled(
  enabled: boolean,
): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { staleApplicationsDigestEnabled: enabled },
    create: { id: SETTINGS_ID, staleApplicationsDigestEnabled: enabled },
  });
}

export async function setHnParserEnabled(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { hnParserEnabled: enabled },
    create: { id: SETTINGS_ID, hnParserEnabled: enabled },
  });
}

export async function setDisabledSources(sources: string[]): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { disabledSources: sources },
    create: { id: SETTINGS_ID, disabledSources: sources },
  });
  logger.info({ disabled: sources }, 'settings: disabled sources updated');
}

export async function setDiscoveryEnabled(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { discoveryEnabled: enabled },
    create: { id: SETTINGS_ID, discoveryEnabled: enabled },
  });
}

export async function setFetchingEnabled(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { fetchingEnabled: enabled },
    create: { id: SETTINGS_ID, fetchingEnabled: enabled },
  });
  logger.info({ enabled }, enabled ? 'settings: job fetching resumed' : 'settings: job fetching paused');
}

/**
 * `disabledSources` is a free-form String[] column. Anything that is not a
 * live AtsType has to be dropped before it reaches a Prisma enum filter —
 * one stale value there throws and takes the whole job down with it.
 */
export function toAtsTypes(values: string[]): AtsType[] {
  const known = Object.values(AtsType) as string[];
  return values.filter((v): v is AtsType => known.includes(v));
}

/**
 * The source families this install does not poll: the ones switched off on
 * Settings → Sources, and HN "Who is hiring" while its parser is off on
 * /discovery. Either switch means "do not read the thread", so the hourly
 * walk, the monthly pull and the quiet-source lists all read this one list.
 */
export function pausedFamilies(settings: Pick<AppSettingsView, 'disabledSources' | 'hnParserEnabled'>): AtsType[] {
  const off = toAtsTypes(settings.disabledSources);
  if (!settings.hnParserEnabled && !off.includes(AtsType.HN_HIRING)) off.push(AtsType.HN_HIRING);
  return off;
}

export async function setSourceHealthAlerts(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { sourceHealthAlerts: enabled },
    create: { id: SETTINGS_ID, sourceHealthAlerts: enabled },
  });
}

export async function setEmployerMode(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { employerMode: enabled },
    create: { id: SETTINGS_ID, employerMode: enabled },
  });
  logger.info({ enabled }, 'settings: employer mode');
}

export const SCREENING_RETENTION_DAYS = { min: 7, max: 365, default: 90 } as const;

export async function setScreeningRetentionDays(days: number): Promise<void> {
  const value = Math.max(SCREENING_RETENTION_DAYS.min, Math.min(SCREENING_RETENTION_DAYS.max, Math.round(days)));
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { screeningRetentionDays: value },
    create: { id: SETTINGS_ID, screeningRetentionDays: value },
  });
}

/** How long the activity log and dismissed postings are kept (ADR 1018). */
export async function getRetention(): Promise<{ activityDays: number | null; dismissedDays: number }> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { activityRetentionDays: true, dismissedRetentionDays: true } });
  return { activityDays: row?.activityRetentionDays ?? null, dismissedDays: row?.dismissedRetentionDays ?? DEFAULT_DISMISSED_DAYS };
}

export async function setRetention(value: { activityDays: number | null; dismissedDays: number }): Promise<void> {
  const data = { activityRetentionDays: value.activityDays, dismissedRetentionDays: value.dismissedDays };
  await prisma.appSettings.upsert({ where: { id: SETTINGS_ID }, update: data, create: { id: SETTINGS_ID, ...data } });
}

function normaliseClassifierMode(raw: string): ClassifierMode {
  return raw === 'two_stage' ? 'two_stage' : 'single';
}

/** The targets with their secrets read back from the secret store (P0-3b): what a sender or the settings page needs. */
export async function listNotificationTargets(): Promise<NotificationTarget[]> {
  return withTargetSecrets(await prisma.notificationTarget.findMany({ orderBy: { id: 'asc' } }));
}

export async function listActiveNotificationTargets(): Promise<NotificationTarget[]> {
  return withTargetSecrets(
    await prisma.notificationTarget.findMany({
      where: { active: true },
      orderBy: { id: 'asc' },
    }),
  );
}

export async function getNotificationTarget(id: number): Promise<NotificationTarget | null> {
  const row = await prisma.notificationTarget.findUnique({ where: { id } });
  return row ? ((await withTargetSecrets([row]))[0] ?? null) : null;
}

/** A target as the settings form or `.env` hands it over — one shape per channel (ADR 0041). */
export type NewTarget =
  | { kind: 'TELEGRAM'; name: string; botToken: string; chatId: string }
  | { kind: 'DISCORD'; name: string; webhookUrl: string };

/**
 * Null means the destination was already there. `findSameDestination` answers
 * that for a user who is not racing themselves; this answers the tab that
 * pressed Add a moment later, which used to be a bare 500. All four
 * callers check it; a new one that forgets adds a target the user is never
 * told about, which is why it is worth checking.
 */
export async function addNotificationTarget(input: NewTarget): Promise<NotificationTarget | null> {
  let row: NotificationTarget;
  try {
    // The column holds the fingerprint; the secret goes to the store (P0-3b).
    row = await prisma.notificationTarget.create({
      data:
        input.kind === 'DISCORD'
          ? { kind: 'DISCORD', name: input.name, webhookUrl: fingerprint(input.webhookUrl), active: true }
          : { kind: 'TELEGRAM', name: input.name, botToken: fingerprint(input.botToken), chatId: input.chatId, active: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    throw err;
  }
  try {
    await storeTargetSecret(row.id, input.kind === 'DISCORD' ? { webhookUrl: input.webhookUrl } : { botToken: input.botToken });
  } catch (err) {
    // A row whose secret never landed could never send: it goes, and the caller hears why.
    await prisma.notificationTarget.delete({ where: { id: row.id } }).catch(() => undefined);
    throw err;
  }
  await recordEvent({ actor: 'user', action: 'notify.target.added', entityType: 'notification-target', entityId: row.id, details: { kind: row.kind } });
  return input.kind === 'DISCORD' ? { ...row, webhookUrl: input.webhookUrl } : { ...row, botToken: input.botToken };
}

/** The row that already names this destination — the same bot and chat, or the same webhook — if any (ADR 0053). */
export async function findSameDestination(input: NewTarget): Promise<NotificationTarget | null> {
  // A row the boot has not moved yet still holds the secret itself.
  return prisma.notificationTarget.findFirst({
    where:
      input.kind === 'DISCORD'
        ? { kind: 'DISCORD', webhookUrl: { in: [fingerprint(input.webhookUrl), input.webhookUrl] } }
        : { kind: 'TELEGRAM', botToken: { in: [fingerprint(input.botToken), input.botToken] }, chatId: input.chatId },
  });
}

export async function toggleNotificationTarget(id: number): Promise<void> {
  const t = await prisma.notificationTarget.findUnique({ where: { id } });
  if (!t) return;
  await prisma.notificationTarget.update({
    where: { id },
    data: { active: !t.active },
  });
}

export async function deleteNotificationTarget(id: number): Promise<void> {
  const gone = await prisma.notificationTarget.delete({ where: { id } }).catch((err) => {
    logger.warn({ err, id }, 'settings: delete target failed (already gone?)');
    return null;
  });
  await forgetTargetSecret(id);
  if (gone) await recordEvent({ actor: 'user', action: 'notify.target.removed', entityType: 'notification-target', entityId: id, details: { kind: gone.kind } });
}

export async function markTargetUsed(id: number): Promise<void> {
  await prisma.notificationTarget
    .update({ where: { id }, data: { lastUsed: new Date() } })
    .catch(() => undefined);
}

export interface TelegramTestResult {
  ok: boolean;
  botUsername?: string;
  error?: string;
  /** On a failure, what Telegram refused: the form words each one apart (#561). */
  failed?: TelegramFailure;
}

/**
 * Dry-validates a Telegram bot token via getMe without sending any message.
 */
export async function validateTelegramBotToken(botToken: string): Promise<TelegramTestResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const meResp = await fetch(`${TELEGRAM_API}/bot${botToken}/getMe`, {
      signal: ctrl.signal,
    });
    if (!meResp.ok) {
      const body = await meResp.text().catch(() => '');
      return { ok: false, failed: telegramFailure('getMe', meResp.status), error: telegramReason(meResp.status, body) };
    }
    const meData = (await meResp.json()) as {
      ok: boolean;
      result?: { username?: string };
    };
    if (!meData.ok) {
      return { ok: false, failed: 'telegram', error: 'getMe responded with ok=false' };
    }
    return { ok: true, botUsername: meData.result?.username };
  } catch (err) {
    return {
      ok: false,
      failed: 'telegram',
      error: err instanceof Error ? err.message : 'unknown error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Replaces the bot token of an existing Telegram notification target.
 * Updates both the secure secret vault and the database fingerprint.
 * Preserves target ID, name, chat ID, and all Profile relationships.
 * Does NOT send any message to Telegram.
 * Unconditionally rejects replacement if global Alerts is enabled.
 */
export function replaceTelegramTargetToken(
  id: number,
  botToken: string,
  db: Pick<Prisma.TransactionClient, 'notificationTarget' | 'appSettings'> = prisma,
  // The activity log's writer; a test passes its own, so it never reaches the real log.
  audit: (input: EventInput) => Promise<void> = recordEvent,
): Promise<boolean> {
  const run = notifySettingsQueue.then(async () => {
    const trimmed = botToken.trim();
    if (!trimmed) {
      throw new Error('empty-token');
    }
    // Standard Telegram bot token format: <bot_id>:<token> (e.g. 123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567)
    if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(trimmed)) {
      throw new Error('invalid-token-format');
    }

    // 1. Unconditionally reject if Alerts is currently enabled
    const settings = await db.appSettings?.findUnique({ where: { id: SETTINGS_ID } });
    if (settings?.telegramEnabled) {
      throw new Error('alerts-enabled');
    }

    const target = await db.notificationTarget.findUnique({ where: { id } });
    if (!target || target.kind !== 'TELEGRAM') return false;

    const fp = fingerprint(trimmed);

    // If identical token submitted, refresh vault persistence and return true (idempotent, consistent)
    if (target.botToken === fp) {
      await storeTargetSecret(id, { botToken: trimmed });
      return true;
    }

    // Ensure we do not collide with another target's @@unique([botToken, chatId])
    const duplicate = await db.notificationTarget.findFirst({
      where: {
        id: { not: id },
        kind: 'TELEGRAM',
        botToken: fp,
        chatId: target.chatId,
      },
    });
    if (duplicate) {
      throw new Error('target-exists');
    }

    // Capture previous secret from vault before modifying, for rollback consistency
    const currentVault = await readSecretJson(SECRET_ACCOUNTS.notifyTargets);
    const prevSecret =
      currentVault && typeof currentVault === 'object' && !Array.isArray(currentVault)
        ? (currentVault as Record<string, { botToken?: string; webhookUrl?: string }>)[String(id)]
        : undefined;

    // Update vault first: if vault storage fails, DB remains untouched
    await storeTargetSecret(id, { botToken: trimmed });

    try {
      // Update DB fingerprint
      await db.notificationTarget.update({
        where: { id },
        data: { botToken: fp },
      });
    } catch (err) {
      // Rollback vault if DB update fails so vault & DB remain consistent
      if (prevSecret) {
        await storeTargetSecret(id, prevSecret).catch(() => {});
      } else {
        await forgetTargetSecret(id).catch(() => {});
      }
      throw err;
    }

    await audit({
      actor: 'user',
      action: 'notify.target.token_replaced',
      entityType: 'notification-target',
      entityId: id,
      details: { kind: 'TELEGRAM' },
    });

    return true;
  });

  notifySettingsQueue = run.catch(() => undefined);
  return run;
}

/**
 * Verifies a (token, chat) pair by calling getMe + sendMessage.
 * Returns success only if both calls return 200 + ok:true.
 */
export async function testTelegramTarget(
  botToken: string,
  chatId: string,
): Promise<TelegramTestResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const meResp = await fetch(`${TELEGRAM_API}/bot${botToken}/getMe`, {
      signal: ctrl.signal,
    });
    if (!meResp.ok) {
      const body = await meResp.text().catch(() => '');
      return { ok: false, failed: telegramFailure('getMe', meResp.status), error: telegramReason(meResp.status, body) };
    }
    const meData = (await meResp.json()) as {
      ok: boolean;
      result?: { username?: string };
    };
    if (!meData.ok) {
      return { ok: false, failed: 'telegram', error: 'getMe responded with ok=false' };
    }
    const botUsername = meData.result?.username;

    const sendResp = await fetch(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        // Plain text, no parse mode: the catalog's words need no escaping here.
        text: t('notify.targetTest'),
        disable_web_page_preview: true,
      }),
      signal: ctrl.signal,
    });
    if (!sendResp.ok) {
      const body = await sendResp.text().catch(() => '');
      return {
        ok: false,
        botUsername,
        failed: telegramFailure('sendMessage', sendResp.status),
        error: telegramReason(sendResp.status, body),
      };
    }
    return { ok: true, botUsername };
  } catch (err) {
    return {
      ok: false,
      failed: 'telegram',
      error: err instanceof Error ? err.message : 'unknown error',
    };
  } finally {
    clearTimeout(timer);
  }
}

export { maskToken } from './text-utils';

/** When the person last marked Company monitoring as seen (ADR 1055, stage 3); null = never. */
export async function getMonitorSeenAt(): Promise<Date | null> {
  const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { monitorSeenAt: true } });
  return row?.monitorSeenAt ?? null;
}

/** Stamped only by the Overview's "Mark as seen" POST, with the moment the page was drawn. */
export async function setMonitorSeenAt(at: Date): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { monitorSeenAt: at },
    create: { id: SETTINGS_ID, monitorSeenAt: at },
  });
}


/**
 * Purpose-separated telemetry consent state (ADR 1075).
 * Returns all-OFF default when unset (existing or fresh install).
 */
export async function getTelemetryConsent(): Promise<TelemetryConsentState> {
  const row = await prisma.appSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { telemetryConsent: true },
  });
  return parseTelemetryConsent(row?.telemetryConsent ?? null);
}

/** Persists the validated purpose-separated telemetry consent state. */
export async function setTelemetryConsent(state: TelemetryConsentState): Promise<void> {
  const value = state as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { telemetryConsent: value },
    create: { id: SETTINGS_ID, telemetryConsent: value },
  });
}
