/*
 * How far the source catalog acts on this install (ADR 1056): each stage adds
 * to the one before, and moving back stops what it added. Pure.
 *   shadow        compute and log; nothing shown, nothing changed
 *   ui            /sources groups and explains; suggestions follow the engine
 *   new_installs  a first boot creates only what fits
 *   backfill      the seed's untouched rows come under location management
 *   reconcile     a change of searches creates and switches on what fits
 *   enforce       what no longer fits is switched off, and not read
 */

export const ROLLOUT_STAGES = ['shadow', 'ui', 'new_installs', 'backfill', 'reconcile', 'enforce'] as const;
export type RolloutStage = (typeof ROLLOUT_STAGES)[number];

/** An install that upgrades: everything explained, nothing switched. */
const DEFAULT_ROLLOUT: RolloutStage = 'ui';
/** A first boot: nothing to protect yet, and the old seed's list is the bug. */
export const FRESH_INSTALL_ROLLOUT: RolloutStage = 'reconcile';

export function parseRolloutStage(value: unknown): RolloutStage {
  return (ROLLOUT_STAGES as readonly unknown[]).includes(value) ? (value as RolloutStage) : DEFAULT_ROLLOUT;
}

export function rolloutReached(current: RolloutStage, wanted: RolloutStage): boolean {
  return ROLLOUT_STAGES.indexOf(current) >= ROLLOUT_STAGES.indexOf(wanted);
}
