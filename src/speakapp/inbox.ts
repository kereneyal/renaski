/*
 * SpeakApp Interview Inbox state (ADR, builds on 1044–1046). Pure here: the
 * disposition a recording can hold, the transitions between them, and the
 * page-open refresh cooldown. Persistence lives in `inbox-store.ts`, keyed by
 * the SHA-256 recording reference (`model.ts:recordingRef`) — never the raw
 * recording id. No transcript, title, speaker name or raw id is ever a part of
 * this state; only the hashed reference, the disposition, timestamps and an
 * optional confirmed round id.
 */

/** The four dispositions a recording can hold in the inbox. */
export const INBOX_STATES = ['new', 'reviewed', 'linked', 'dismissed'] as const;
export type InboxState = (typeof INBOX_STATES)[number];

/** What happened to a recording; drives the next state. */
export type InboxEvent = 'reviewed' | 'linked' | 'dismissed' | 'restored';

/**
 * The next disposition. `hadRound` is whether a confirmed round id is on record
 * (so a restored item that was once linked returns to linked, not new).
 * Reviewing or linking lifts a dismissed item back out; linking always wins.
 */
export function nextInboxState(current: InboxState, event: InboxEvent, hadRound: boolean): InboxState {
  switch (event) {
    case 'linked':
      return 'linked';
    case 'dismissed':
      return 'dismissed';
    case 'reviewed':
      return current === 'linked' ? 'linked' : 'reviewed';
    case 'restored':
      return current === 'dismissed' ? (hadRound ? 'linked' : 'new') : current;
  }
}

/**
 * How long a successful metadata refresh stays fresh. On page-open the inbox
 * refreshes at most once, and only when the last success is older than this —
 * a conservative ten minutes, so opening the page repeatedly does not hammer
 * SpeakApp, while "Refresh now" is always available for an immediate check.
 */
export const REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

/** True when an automatic page-open refresh is due: never refreshed, or last success older than the cooldown. */
export function isRefreshStale(lastRefreshAt: Date | null, now: Date = new Date()): boolean {
  if (!lastRefreshAt) return true;
  return now.getTime() - lastRefreshAt.getTime() >= REFRESH_COOLDOWN_MS;
}

/** Count of recordings in each disposition, for the inbox's group headers. */
export function countByState(states: readonly InboxState[]): Record<InboxState, number> {
  const counts: Record<InboxState, number> = { new: 0, reviewed: 0, linked: 0, dismissed: 0 };
  for (const s of states) counts[s] += 1;
  return counts;
}
