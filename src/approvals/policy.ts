/*
 * The permission model of the Copilot spec §8, as code (ADR 1004). Pure.
 *
 * Every action the system can take has exactly one rule. `auto` runs on its
 * own; `auto_logged` runs on its own and writes an event; `approval` waits
 * for the person's yes on the approval screen; `verbatim` waits for a yes on
 * the exact words (salary, work eligibility, other sensitive data);
 * `user_only` is never run by the system at all — the person does it outside,
 * and the system only records that they did; `forbidden` is never run by
 * anyone through this system.
 */

export const RULES = ['auto', 'auto_logged', 'approval', 'verbatim', 'user_only', 'forbidden'] as const;
export type Rule = (typeof RULES)[number];

export const ACTIONS = {
  // Internal and reversible (§8 rows 1–4).
  'job.ingest': 'auto',
  'job.normalize': 'auto',
  'job.dedupe': 'auto',
  'job.extract': 'auto_logged',
  'job.score': 'auto_logged',
  'company.research': 'auto_logged',
  'draft.create': 'auto',
  'task.create': 'auto',
  'reminder.create': 'auto',
  // Needs the person's approval (§8 rows 5–10).
  'claim.change': 'approval',
  'scoring.weights.change': 'approval',
  'document.finalize': 'approval',
  'email.draft.create': 'approval',
  'calendar.event.create': 'approval',
  'form.prefill': 'approval',
  // Word-for-word approval (§8 row 11).
  'sensitive.disclose': 'verbatim',
  // The person only (§8 rows 12–14).
  'message.send': 'user_only',
  'email.send': 'user_only',
  'application.submit': 'user_only',
  'captcha.solve': 'user_only',
  // Never (§8 rows 15–16).
  'linkedin.automate': 'forbidden',
  'message.bulk_send': 'forbidden',
} as const satisfies Record<string, Rule>;

export type ActionKind = keyof typeof ACTIONS;

export function isActionKind(value: string): value is ActionKind {
  return Object.prototype.hasOwnProperty.call(ACTIONS, value);
}

export function ruleFor(action: ActionKind): Rule {
  return ACTIONS[action];
}

/** Whether the system may run the action without an approval row. */
export function runsWithoutApproval(action: ActionKind): boolean {
  const rule = ruleFor(action);
  return rule === 'auto' || rule === 'auto_logged';
}

/** Whether the action goes through the approval queue. */
export function needsApproval(action: ActionKind): boolean {
  const rule = ruleFor(action);
  return rule === 'approval' || rule === 'verbatim';
}

/** Whether the system may ever run it, approved or not. */
export function systemMayRun(action: ActionKind): boolean {
  const rule = ruleFor(action);
  return rule !== 'user_only' && rule !== 'forbidden';
}

export class ActionRefused extends Error {
  constructor(
    readonly action: ActionKind,
    readonly rule: Rule,
  ) {
    super(`action ${action} is ${rule}: the system does not run it`);
    this.name = 'ActionRefused';
  }
}
