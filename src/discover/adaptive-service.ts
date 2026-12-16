/*
 * Suggestion-only Adaptive Learning persistence and approval flow (Phase C).
 *
 * Guarantees:
 * - Never modifies DiscoverProfile without explicit user Accept.
 * - Stores previousSnapshot on Accept so Undo restores the exact prior profile field.
 * - Zero LLM calls; per-profile isolation.
 */

import type { DiscoverProfile, DiscoverProfileSuggestion, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import type { WorkplaceCode } from '../location';
import {
  generateAdaptiveSuggestionsPure,
  isSuggestionStillValidForProfile,
  type AdaptiveBehaviorSample,
  type SuggestionPayload,
} from './adaptive';

export async function generateProfileSuggestions(
  profileId: number,
  options: { now?: Date } = {},
): Promise<DiscoverProfileSuggestion[]> {
  const profile = await prisma.discoverProfile.findUnique({ where: { id: profileId } });
  if (!profile) return [];

  const [results, existing] = await Promise.all([
    prisma.discoverResult.findMany({
      where: { profileId, state: { in: ['SAVED', 'DISMISSED'] } },
      include: {
        listing: {
          select: {
            title: true,
            normalizedTitle: true,
            employerName: true,
            seniority: true,
            workplace: true,
          },
        },
      },
      orderBy: { lastMatchedAt: 'desc' },
      take: 300,
    }),
    prisma.discoverProfileSuggestion.findMany({
      where: { profileId },
      select: { suggestionKey: true, status: true },
    }),
  ]);

  const suppressedKeys = new Set(
    existing
      .filter((e) => e.status === 'REJECTED' || e.status === 'UNDONE' || e.status === 'ACCEPTED')
      .map((e) => e.suggestionKey),
  );

  const samples: AdaptiveBehaviorSample[] = results.map((r) => ({
    resultId: r.id,
    state: r.state as 'SAVED' | 'DISMISSED',
    dismissReason: r.dismissReason,
    title: r.listing.title,
    normalizedTitle: r.listing.normalizedTitle,
    employerName: r.listing.employerName,
    seniority: r.listing.seniority,
    workplace: r.listing.workplace as WorkplaceCode,
    actionAt: (r.state === 'SAVED' ? r.savedAt : r.dismissedAt) ?? r.lastMatchedAt,
  }));

  const proposed = generateAdaptiveSuggestionsPure(
    {
      id: profile.id,
      includedTitles: profile.includedTitles,
      excludedTerms: profile.excludedTerms,
      seniority: profile.seniority,
      workplace: profile.workplace as WorkplaceCode[],
    },
    samples,
    { now: options.now, suppressedKeys },
  );

  for (const s of proposed) {
    await prisma.discoverProfileSuggestion.upsert({
      where: { profileId_suggestionKey: { profileId, suggestionKey: s.suggestionKey } },
      create: {
        profileId,
        ruleVersion: s.ruleVersion,
        suggestionKey: s.suggestionKey,
        kind: s.kind,
        payload: s.payload as unknown as Prisma.InputJsonValue,
        confidence: s.confidence,
        expectedEffect: s.expectedEffect,
        evidence: s.evidence as unknown as Prisma.InputJsonValue,
        status: 'PENDING',
      },
      update: {
        evidence: s.evidence as unknown as Prisma.InputJsonValue,
        confidence: s.confidence,
        expectedEffect: s.expectedEffect,
      },
    });
  }

  return listProfileSuggestions(profileId);
}

export async function listProfileSuggestions(profileId: number): Promise<DiscoverProfileSuggestion[]> {
  return prisma.discoverProfileSuggestion.findMany({
    where: { profileId, status: { in: ['PENDING', 'ACCEPTED'] } },
    orderBy: [{ status: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    take: 20,
  });
}

function applyPayloadToProfile(
  profile: DiscoverProfile,
  payload: SuggestionPayload,
): { updateData: Prisma.DiscoverProfileUpdateInput; previousSnapshot: unknown } {
  const val = payload.value.trim();
  if (payload.field === 'includedTitles') {
    const prev = [...profile.includedTitles];
    const next =
      payload.action === 'add'
        ? [...new Set([...prev, val])]
        : prev.filter((t) => t.toLowerCase() !== val.toLowerCase());
    return { updateData: { includedTitles: next }, previousSnapshot: { field: 'includedTitles', values: prev } };
  }
  if (payload.field === 'excludedTerms') {
    const prev = [...profile.excludedTerms];
    const next =
      payload.action === 'add'
        ? [...new Set([...prev, val])]
        : prev.filter((t) => t.toLowerCase() !== val.toLowerCase());
    return { updateData: { excludedTerms: next }, previousSnapshot: { field: 'excludedTerms', values: prev } };
  }
  if (payload.field === 'seniority') {
    const prev = [...profile.seniority];
    const next =
      payload.action === 'add'
        ? [...new Set([...prev, val])]
        : prev.filter((t) => t.toLowerCase() !== val.toLowerCase());
    return { updateData: { seniority: next }, previousSnapshot: { field: 'seniority', values: prev } };
  }
  const prev = [...profile.workplace];
  const wpVal = val as WorkplaceCode;
  const next =
    payload.action === 'add'
      ? [...new Set([...prev, wpVal])]
      : prev.filter((t) => t !== wpVal);
  return { updateData: { workplace: next }, previousSnapshot: { field: 'workplace', values: prev } };
}

export async function decideProfileSuggestion(
  suggestionId: number,
  decision: 'accept' | 'reject' | 'snooze' | 'undo',
): Promise<{ ok: boolean; profileId?: number }> {
  const row = await prisma.discoverProfileSuggestion.findUnique({ where: { id: suggestionId } });
  if (!row) return { ok: false };

  const now = new Date();
  const payload = row.payload as unknown as SuggestionPayload;

  if (decision === 'reject' || decision === 'snooze') {
    if (row.status !== 'PENDING') return { ok: false };
    const status = decision === 'reject' ? 'REJECTED' : 'SNOOZED';
    await prisma.discoverProfileSuggestion.update({
      where: { id: row.id },
      data: { status, decidedAt: now },
    });
    await recordEvent({
      actor: 'user',
      action: 'discover.suggestion.decided',
      entityType: 'discover_profile',
      entityId: row.profileId,
      details: { suggestionId: row.id, decision: status, kind: row.kind },
    }).catch(() => undefined);
    return { ok: true, profileId: row.profileId };
  }

  if (decision === 'accept') {
    if (row.status !== 'PENDING') return { ok: false };
    const profile = await prisma.discoverProfile.findUnique({ where: { id: row.profileId } });
    if (!profile) return { ok: false };
    const { updateData, previousSnapshot } = applyPayloadToProfile(profile, payload);

    await prisma.$transaction([
      prisma.discoverProfile.update({ where: { id: profile.id }, data: updateData }),
      prisma.discoverProfileSuggestion.update({
        where: { id: row.id },
        data: {
          status: 'ACCEPTED',
          previousSnapshot: previousSnapshot as Prisma.InputJsonValue,
          decidedAt: now,
        },
      }),
    ]);

    await recordEvent({
      actor: 'user',
      action: 'discover.suggestion.decided',
      entityType: 'discover_profile',
      entityId: row.profileId,
      details: { suggestionId: row.id, decision: 'ACCEPTED', kind: row.kind },
    }).catch(() => undefined);
    return { ok: true, profileId: row.profileId };
  }

  // Undo
  if (row.status !== 'ACCEPTED' || !row.previousSnapshot) return { ok: false };
  const snap = row.previousSnapshot as { field: SuggestionPayload['field']; values: string[] };
  const restoreData: Prisma.DiscoverProfileUpdateInput =
    snap.field === 'includedTitles'
      ? { includedTitles: snap.values }
      : snap.field === 'excludedTerms'
        ? { excludedTerms: snap.values }
        : snap.field === 'seniority'
          ? { seniority: snap.values }
          : { workplace: snap.values as WorkplaceCode[] };

  await prisma.$transaction([
    prisma.discoverProfile.update({ where: { id: row.profileId }, data: restoreData }),
    prisma.discoverProfileSuggestion.update({
      where: { id: row.id },
      data: { status: 'UNDONE', undoneAt: now },
    }),
  ]);

  await recordEvent({
    actor: 'user',
    action: 'discover.suggestion.decided',
    entityType: 'discover_profile',
    entityId: row.profileId,
    details: { suggestionId: row.id, decision: 'UNDONE', kind: row.kind },
  }).catch(() => undefined);
  return { ok: true, profileId: row.profileId };
}

export async function invalidateSuggestionsOnProfileEdit(profileId: number): Promise<number> {
  const [profile, active] = await Promise.all([
    prisma.discoverProfile.findUnique({ where: { id: profileId } }),
    prisma.discoverProfileSuggestion.findMany({
      where: { profileId, status: { in: ['PENDING', 'SNOOZED'] } },
    }),
  ]);
  if (!profile || active.length === 0) return 0;

  const invalidIds = active
    .filter(
      (s) =>
        !isSuggestionStillValidForProfile(
          {
            id: profile.id,
            includedTitles: profile.includedTitles,
            excludedTerms: profile.excludedTerms,
            seniority: profile.seniority,
            workplace: profile.workplace as WorkplaceCode[],
          },
          s.payload as unknown as SuggestionPayload,
        ),
    )
    .map((s) => s.id);

  if (invalidIds.length === 0) return 0;
  const res = await prisma.discoverProfileSuggestion.updateMany({
    where: { id: { in: invalidIds } },
    data: { status: 'SUPERSEDED' },
  });
  return res.count;
}
