/*
 * Discovery Result State Machine & Listing Liveness Lifecycle.
 *
 * Result States (per Search Profile + Listing):
 * - NEW: First discovered for this search profile; user has not acted on it.
 * - SEEN: User viewed or explicitly marked the listing as seen.
 * - SAVED: User saved the listing into the main Renaski Job pipeline (`Job`).
 * - DISMISSED: User explicitly dismissed the listing with a structured `DismissReason`.
 *
 * Invariants:
 * - A subsequent discovery run MUST NEVER overwrite `SAVED` or `DISMISSED` back to `NEW` or `SEEN`.
 * - Dismissing a listing requires a valid `DismissReason` from `DISMISS_REASONS`.
 * - Restoring a `DISMISSED` listing transitions it to `SEEN` and clears `dismissReason`.
 * - `SAVED` is terminal for discovery state transitions unless the linked `Job` is deleted.
 *
 * Listing Liveness Lifecycle (`active` | `stale` | `closed`):
 * - Failed, rate-limited, timed-out, or partial source checks NEVER increment `consecutiveMisses`.
 * - Only a full-board (`listedInFull && status === 'ok'`) fetch where the listing was absent
 *   increments `consecutiveMisses`.
 * - 1 consecutive full-board miss → `stale`; 3 consecutive full-board misses → `closed`.
 * - Re-seeing the listing on any check resets `consecutiveMisses = 0` and `lifecycle = 'active'`.
 *
 * Pure — no DB, no HTTP, no AI.
 */

export const DISCOVER_STATES = ['NEW', 'SEEN', 'SAVED', 'DISMISSED'] as const;
export type DiscoverResultState = (typeof DISCOVER_STATES)[number];

export const DISMISS_REASONS = [
  'wrong_role',
  'wrong_seniority',
  'salary',
  'location',
  'company',
  'missing_requirement',
  'already_applied',
  'duplicate',
  'other',
] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export function isDismissReason(value: unknown): value is DismissReason {
  return typeof value === 'string' && (DISMISS_REASONS as readonly string[]).includes(value);
}

const LISTING_LIFECYCLES = ['active', 'stale', 'closed'] as const;
export type ListingLifecycle = (typeof LISTING_LIFECYCLES)[number];

const CONSECUTIVE_MISSES_TO_STALE = 1;
const CONSECUTIVE_MISSES_TO_CLOSE = 3;

export type DiscoverResultAction =
  | { type: 'rediscovered' }
  | { type: 'mark_seen' }
  | { type: 'dismiss'; reason: DismissReason }
  | { type: 'restore' }
  | { type: 'save_to_pipeline' };

export interface DiscoverResultSnapshot {
  state: DiscoverResultState;
  dismissReason: DismissReason | null;
  seenAt: Date | null;
  savedAt: Date | null;
  dismissedAt: Date | null;
}

/**
 * Pure state-transition reducer for a `DiscoverResult` row.
 */
export function transitionResultState(
  current: DiscoverResultSnapshot,
  action: DiscoverResultAction,
  now: Date = new Date(),
): DiscoverResultSnapshot {
  switch (action.type) {
    case 'rediscovered': {
      // Never overwrite user decisions (SEEN, SAVED, DISMISSED) when a job is re-seen on a later run
      return current;
    }
    case 'mark_seen': {
      if (current.state === 'SAVED' || current.state === 'DISMISSED') {
        return current;
      }
      return {
        ...current,
        state: 'SEEN',
        seenAt: current.seenAt ?? now,
      };
    }
    case 'dismiss': {
      if (current.state === 'SAVED') {
        // A listing already saved to the pipeline is managed in the pipeline, not auto-dismissed
        return current;
      }
      return {
        ...current,
        state: 'DISMISSED',
        dismissReason: action.reason,
        dismissedAt: now,
        seenAt: current.seenAt ?? now,
      };
    }
    case 'restore': {
      if (current.state !== 'DISMISSED') {
        return current;
      }
      return {
        ...current,
        state: 'SEEN',
        dismissReason: null,
        dismissedAt: null,
        seenAt: current.seenAt ?? now,
      };
    }
    case 'save_to_pipeline': {
      return {
        state: 'SAVED',
        dismissReason: null,
        dismissedAt: null,
        seenAt: current.seenAt ?? now,
        savedAt: current.savedAt ?? now,
      };
    }
  }
}

export interface ListingLivenessSnapshot {
  lifecycle: ListingLifecycle;
  consecutiveMisses: number;
  staleAt: Date | null;
  closedAt: Date | null;
}

export type SourceObservationOutcome =
  | { kind: 'present' }
  | { kind: 'absent_on_full_board_ok' }
  | { kind: 'source_failed_or_partial' };

/**
 * Pure liveness reducer for a `DiscoverListing` / `DiscoverSourceListing`.
 * Failed or partial source runs NEVER mark existing listings stale or closed.
 */
export function transitionListingLiveness(
  current: ListingLivenessSnapshot,
  observation: SourceObservationOutcome,
  now: Date = new Date(),
): ListingLivenessSnapshot {
  switch (observation.kind) {
    case 'present': {
      return {
        lifecycle: 'active',
        consecutiveMisses: 0,
        staleAt: null,
        closedAt: null,
      };
    }
    case 'source_failed_or_partial': {
      // Do not touch liveness when the source check failed, timed out, or was partial
      return current;
    }
    case 'absent_on_full_board_ok': {
      const consecutiveMisses = current.consecutiveMisses + 1;
      if (consecutiveMisses >= CONSECUTIVE_MISSES_TO_CLOSE) {
        return {
          lifecycle: 'closed',
          consecutiveMisses,
          staleAt: current.staleAt ?? now,
          closedAt: current.closedAt ?? now,
        };
      }
      if (consecutiveMisses >= CONSECUTIVE_MISSES_TO_STALE) {
        return {
          lifecycle: 'stale',
          consecutiveMisses,
          staleAt: current.staleAt ?? now,
          closedAt: null,
        };
      }
      return {
        ...current,
        consecutiveMisses,
      };
    }
  }
}
