import type { SpeakAppRecording as Row } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { SETTINGS_ID } from '../settings';
import { nextInboxState, type InboxState } from './inbox';

/*
 * The only file that touches `speakapp_recording` and the one AppSettings
 * refresh-timestamp column that backs the inbox cooldown (ADR 1050). It stores
 * the minimum the inbox workflow needs — the SHA-256 recording reference, the
 * disposition, the timestamps and an optional confirmed round id — and NEVER a
 * transcript, a title, a speaker name, a raw recording id or a credential.
 * Audit rows carry the hashed reference and non-sensitive counts only.
 */

export interface InboxRecord {
  recordingRef: string;
  state: InboxState;
  confirmedRoundId: number | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  stateChangedAt: Date;
}

const asState = (value: string): InboxState =>
  value === 'reviewed' || value === 'linked' || value === 'dismissed' ? value : 'new';

const toRecord = (row: Row): InboxRecord => ({
  recordingRef: row.recordingRef,
  state: asState(row.state),
  confirmedRoundId: row.confirmedRoundId,
  firstSeenAt: row.firstSeenAt,
  lastSeenAt: row.lastSeenAt,
  stateChangedAt: row.stateChangedAt,
});

/** The last successful metadata refresh, for the page-open cooldown. */
export async function getRefreshedAt(): Promise<Date | null> {
  const row = await prisma.appSettings.upsert({ where: { id: SETTINGS_ID }, update: {}, create: { id: SETTINGS_ID }, select: { speakappRefreshedAt: true } });
  return row.speakappRefreshedAt ?? null;
}

/** Forget the cooldown so the next page-open refreshes (used on disconnect). */
export async function clearRefreshedAt(): Promise<void> {
  await prisma.appSettings.update({ where: { id: SETTINGS_ID }, data: { speakappRefreshedAt: null } }).catch(() => undefined);
}

/**
 * Record that a metadata refresh listed these recording references: a new one
 * enters as `new`, an existing one keeps its disposition and advances
 * `lastSeenAt`. Stamps the refresh time. Only hashed references are written.
 */
export async function recordRefresh(refs: readonly string[], now: Date = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const ref of refs) {
      await tx.speakAppRecording.upsert({
        where: { recordingRef: ref },
        update: { lastSeenAt: now },
        create: { recordingRef: ref, state: 'new', firstSeenAt: now, lastSeenAt: now, stateChangedAt: now },
      });
    }
    await tx.appSettings.upsert({ where: { id: SETTINGS_ID }, update: { speakappRefreshedAt: now }, create: { id: SETTINGS_ID, speakappRefreshedAt: now } });
  });
}

/** The stored inbox rows for the given references, by reference. */
export async function inboxByRef(refs: readonly string[]): Promise<Map<string, InboxRecord>> {
  if (refs.length === 0) return new Map();
  const rows = await prisma.speakAppRecording.findMany({ where: { recordingRef: { in: [...refs] } } });
  return new Map(rows.map((row) => [row.recordingRef, toRecord(row)]));
}

/** Items that still need the person's review, without reading any recording metadata. */
export async function pendingInboxCount(): Promise<number> {
  return prisma.speakAppRecording.count({ where: { state: { in: ['new', 'reviewed'] } } });
}

/** Upsert a row to `state new` if absent, so a transition can be applied even before a refresh stored it. */
async function ensureRow(ref: string, now: Date): Promise<Row> {
  return prisma.speakAppRecording.upsert({
    where: { recordingRef: ref },
    update: {},
    create: { recordingRef: ref, state: 'new', firstSeenAt: now, lastSeenAt: now, stateChangedAt: now },
  });
}

/** The person opened the transcript: lift the disposition to reviewed (linked stays linked). No audit — the read route records that. */
export async function markReviewed(ref: string, now: Date = new Date()): Promise<void> {
  const row = await ensureRow(ref, now);
  const state = nextInboxState(asState(row.state), 'reviewed', row.confirmedRoundId !== null);
  if (state !== row.state) await prisma.speakAppRecording.update({ where: { recordingRef: ref }, data: { state, stateChangedAt: now } });
}

/** The person confirmed a round and saved notes/debrief: mark linked and remember the round. */
export async function markLinked(ref: string, roundId: number, now: Date = new Date()): Promise<void> {
  const row = await ensureRow(ref, now);
  const state = nextInboxState(asState(row.state), 'linked', true);
  await prisma.speakAppRecording.update({ where: { recordingRef: ref }, data: { state, confirmedRoundId: roundId, stateChangedAt: now } });
  await recordEvent({ actor: 'user', action: 'speakapp.inbox.linked', entityType: 'speakapp-recording', entityId: ref, details: { round: roundId } });
}

/** Dismiss a recording from the inbox (restorable). Never touches SpeakApp. */
export async function dismiss(ref: string, now: Date = new Date()): Promise<void> {
  const row = await ensureRow(ref, now);
  const state = nextInboxState(asState(row.state), 'dismissed', row.confirmedRoundId !== null);
  await prisma.speakAppRecording.update({ where: { recordingRef: ref }, data: { state, stateChangedAt: now } });
  await recordEvent({ actor: 'user', action: 'speakapp.inbox.dismissed', entityType: 'speakapp-recording', entityId: ref, details: { outcome: 'ok' } });
}

/** Restore a dismissed recording to linked (if it had a round) or new. */
export async function restore(ref: string, now: Date = new Date()): Promise<void> {
  const row = await prisma.speakAppRecording.findUnique({ where: { recordingRef: ref } });
  if (!row) return;
  const state = nextInboxState(asState(row.state), 'restored', row.confirmedRoundId !== null);
  if (state !== row.state) await prisma.speakAppRecording.update({ where: { recordingRef: ref }, data: { state, stateChangedAt: now } });
  await recordEvent({ actor: 'user', action: 'speakapp.inbox.restored', entityType: 'speakapp-recording', entityId: ref, details: { outcome: 'ok' } });
}
