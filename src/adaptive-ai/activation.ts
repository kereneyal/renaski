import { z } from 'zod';
import type { AiProviderId } from '../ai-engine';
import type { AiBilling } from '../ai-usage';
import { priceOf } from '../ai-prices';
import { admits, COST_MODES, type CostMode, type CostPolicy, type PolicyRefusal } from './policy';

/*
 * The adaptive engine switched on in the product (ADR 1060, phase 2). Pure.
 *
 * What the person chose is one JSON column, `AppSettings.adaptiveAi`, read
 * through `readAdaptiveSettings`; NULL or anything unreadable is the
 * default, which is OFF. Off, nothing here runs and the engine chain is
 * exactly what it was (ADR 0013/0060): `chainFilter` returns null and
 * `ai-failover.ts:runChain` reads no filter.
 *
 * On, it narrows the chain the person already set up — it never adds an
 * engine, never reorders one and never picks a model:
 * - consent is the outer rule. Without "cloud" no text leaves this machine
 *   (local-only, whatever the mode says); without "paid" no call is billed
 *   per token (balanced falls back to free-first).
 * - the mode and the monthly budget (the AI tab's existing one, ADR 0055)
 *   then decide per engine through `policy.ts:admits`, with this call's
 *   estimate from the price table; a billed model the table does not price
 *   is refused, never assumed free.
 * - "downloads" and the update check are recorded here and read only by
 *   `updates.ts`, which nothing in the product runs yet: no model is pulled.
 */

const AdaptiveSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(COST_MODES).default('free-first'),
  consent: z
    .object({
      cloud: z.boolean().default(false),
      paid: z.boolean().default(false),
      downloads: z.boolean().default(false),
    })
    .default({ cloud: false, paid: false, downloads: false }),
  updates: z
    .object({
      checkEveryDays: z.number().int().min(1).max(90).default(7),
    })
    .default({ checkEveryDays: 7 }),
});

export type AdaptiveSettings = z.infer<typeof AdaptiveSettingsSchema>;

export const DEFAULT_ADAPTIVE_SETTINGS: AdaptiveSettings = AdaptiveSettingsSchema.parse({});

export const UPDATE_INTERVALS = [7, 30] as const;

export function readAdaptiveSettings(raw: unknown): AdaptiveSettings {
  const parsed = AdaptiveSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : DEFAULT_ADAPTIVE_SETTINGS;
}

/** The form on the AI tab: checkboxes arrive as "on" or not at all. */
export function adaptiveFromForm(form: Record<string, unknown>): AdaptiveSettings {
  const on = (k: string) => form[k] === 'on' || form[k] === '1' || form[k] === 'true';
  const mode = COST_MODES.includes(form.mode as CostMode) ? (form.mode as CostMode) : 'free-first';
  const every = Number(form.checkEveryDays);
  return AdaptiveSettingsSchema.parse({
    enabled: on('enabled'),
    mode,
    consent: { cloud: on('consentCloud'), paid: on('consentPaid'), downloads: on('consentDownloads') },
    updates: { checkEveryDays: (UPDATE_INTERVALS as readonly number[]).includes(every) ? every : 7 },
  });
}

/** The mode that applies once consent is read: no cloud consent is local-only, no paid consent is never billed. */
export function effectiveMode(s: AdaptiveSettings): CostMode {
  if (!s.consent.cloud) return 'local-only';
  if (s.mode === 'balanced' && !s.consent.paid) return 'free-first';
  return s.mode;
}

export interface PolicyInput {
  /** The AI tab's monthly budget (AppSettings.aiBudgetCents); null = none. */
  budgetCents: number | null;
  billedThisMonthMicroUsd: number;
  /** The engines the person enabled, in their order (the only cloud engines that may receive text). */
  enabledEngines: readonly AiProviderId[];
}

export function adaptivePolicy(s: AdaptiveSettings, input: PolicyInput): CostPolicy {
  return {
    mode: effectiveMode(s),
    monthlyBudgetMicroUsd: s.consent.paid ? Math.max(0, input.budgetCents ?? 0) * 10_000 : 0,
    spentThisMonthMicroUsd: input.billedThisMonthMicroUsd,
    approvedEngines: input.enabledEngines,
  };
}

/** Characters per token, the estimate's rough rule; Hebrew is denser, so this over-counts English and is close for Hebrew. */
const CHARS_PER_TOKEN = 3;

export interface CallSize {
  promptChars: number;
  maxTokens: number;
}

/** What this call would cost on this engine and model, in micro-dollars; 0 when not billed, null when not priced. */
export function estimateMicroUsd(billing: AiBilling, model: string, size: CallSize): number | null {
  if (billing !== 'billed') return 0;
  const price = priceOf(model);
  if (!price) return null;
  return Math.round(Math.ceil(size.promptChars / CHARS_PER_TOKEN) * price.input + size.maxTokens * price.output);
}

export interface EngineFacts {
  id: AiProviderId;
  billing: AiBilling;
  model: string;
}

export interface ChainDecision {
  allowed: AiProviderId[];
  refused: { id: AiProviderId; reason: PolicyRefusal }[];
}

/**
 * The engines of a call's chain the policy admits, in the chain's own order.
 * An engine counts as local only when its billing says so (`ai-usage.ts:billingOf`:
 * the local engine, or the OpenAI-compatible one pointed at this machine).
 */
export function decideChain(chain: readonly EngineFacts[], policy: CostPolicy, size: CallSize): ChainDecision {
  const allowed: AiProviderId[] = [];
  const refused: ChainDecision['refused'] = [];
  for (const e of chain) {
    const estimate = estimateMicroUsd(e.billing, e.model, size);
    const verdict = admits({ provider: e.id, billing: e.billing, local: e.billing === 'local' }, estimate, policy);
    if (verdict.ok) allowed.push(e.id);
    else refused.push({ id: e.id, reason: verdict.reason });
  }
  return { allowed, refused };
}
