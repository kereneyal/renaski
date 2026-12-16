/*
 * Assisted-Apply Safety Foundation Service (Phase D).
 *
 * Guarantees:
 * - Dry-run readiness packet only; NEVER submits external applications or calls ATS portals.
 * - Duplicate-click idempotency via @@unique([jobId, idempotencyKey]).
 * - Automatic expiration when Job, Career Master, or Resume changes (fingerprint mismatch) or TTL lapses.
 * - Immutable Event audit on preparation, approval for manual submission, and cancellation.
 */

import type { AssistedApplyPacket, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import {
  buildAssistedApplyPacketPure,
  canTransitionAssistedApply,
  PACKET_TTL_MS,
  type AssistedApplyState,
} from './assisted-apply';

async function loadJobApplyInputs(jobId: number) {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    include: { company: { select: { name: true } } },
  });
  if (!job) return null;

  const [careerItems, claims, latestResume] = await Promise.all([
    prisma.careerItem.findMany({
      where: { status: 'confirmed', evidenceLevel: 'user_confirmed' },
      select: { id: true, kind: true, status: true, evidenceLevel: true, role: true, employer: true, text: true },
      orderBy: { id: 'asc' },
      take: 25,
    }),
    prisma.claim.findMany({
      where: { verificationStatus: 'verified', externalUseAllowed: true, sensitivity: 'normal' },
      select: { id: true, type: true, canonicalText: true, verificationStatus: true, sensitivity: true, externalUseAllowed: true },
      orderBy: { id: 'asc' },
      take: 25,
    }),
    job.appliedResumeId
      ? prisma.resume.findUnique({ where: { id: job.appliedResumeId }, select: { id: true } })
      : prisma.resume.findFirst({ where: { hidden: false }, orderBy: { id: 'desc' }, select: { id: true } }),
  ]);

  return {
    job,
    resumeId: latestResume?.id ?? null,
    built: buildAssistedApplyPacketPure({
      jobId: job.id,
      title: job.title,
      companyName: job.company.name,
      applyUrl: job.url,
      jobUpdatedAt: job.fetchedAt,
      resumeId: latestResume?.id ?? null,
      careerItems,
      claims,
    }),
  };
}

export async function listAssistedApplyPacketsForJob(jobId: number): Promise<AssistedApplyPacket[]> {
  return prisma.assistedApplyPacket.findMany({
    where: { jobId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 10,
  });
}

export async function prepareAssistedApplyPacket(
  jobId: number,
  options: { idempotencyKey: string; now?: Date },
): Promise<{ ok: true; packet: AssistedApplyPacket; reused: boolean } | { ok: false; reason: 'not_found' | 'invalid_key' }> {
  const key = options.idempotencyKey.trim();
  if (key.length < 8) return { ok: false, reason: 'invalid_key' };

  const existing = await prisma.assistedApplyPacket.findUnique({
    where: { jobId_idempotencyKey: { jobId, idempotencyKey: key } },
  });
  if (existing) {
    return { ok: true, packet: existing, reused: true };
  }

  const inputs = await loadJobApplyInputs(jobId);
  if (!inputs) return { ok: false, reason: 'not_found' };

  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + PACKET_TTL_MS);

  // Expire prior active packets whose fingerprint no longer matches
  await prisma.assistedApplyPacket.updateMany({
    where: {
      jobId,
      status: { in: ['DRAFT', 'READY_FOR_REVIEW', 'BLOCKED', 'APPROVED_FOR_MANUAL_SUBMISSION'] },
      fingerprint: { not: inputs.built.fingerprint },
    },
    data: { status: 'EXPIRED' },
  });

  const packet = await prisma.assistedApplyPacket.create({
    data: {
      jobId,
      status: inputs.built.status,
      fingerprint: inputs.built.fingerprint,
      idempotencyKey: key,
      readinessChecklist: inputs.built.readinessChecklist as unknown as Prisma.InputJsonValue,
      answerDrafts: inputs.built.answerDrafts as unknown as Prisma.InputJsonValue,
      packetSnapshot: inputs.built.packetSnapshot as unknown as Prisma.InputJsonValue,
      expiresAt,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'assisted_apply.prepared',
    entityType: 'job',
    entityId: jobId,
    details: { packetId: packet.id, status: packet.status, fingerprint: packet.fingerprint, dryRunOnly: true },
  }).catch(() => undefined);

  return { ok: true, packet, reused: false };
}

export async function approveAssistedApplyPacket(
  packetId: number,
  options: { confirmed: boolean; now?: Date },
): Promise<
  | { ok: true; packet: AssistedApplyPacket }
  | { ok: false; reason: 'not_found' | 'consent_required' | 'expired' | 'invalid_state' }
> {
  if (!options.confirmed) return { ok: false, reason: 'consent_required' };
  const packet = await prisma.assistedApplyPacket.findUnique({ where: { id: packetId } });
  if (!packet) return { ok: false, reason: 'not_found' };

  const now = options.now ?? new Date();
  const inputs = await loadJobApplyInputs(packet.jobId);
  if (!inputs || packet.expiresAt <= now || inputs.built.fingerprint !== packet.fingerprint) {
    await prisma.assistedApplyPacket.update({
      where: { id: packet.id },
      data: { status: 'EXPIRED' },
    });
    return { ok: false, reason: 'expired' };
  }

  if (!canTransitionAssistedApply(packet.status as AssistedApplyState, 'APPROVED_FOR_MANUAL_SUBMISSION')) {
    return { ok: false, reason: 'invalid_state' };
  }

  const updated = await prisma.assistedApplyPacket.update({
    where: { id: packet.id },
    data: {
      status: 'APPROVED_FOR_MANUAL_SUBMISSION',
      approvedAt: now,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'assisted_apply.approved',
    entityType: 'job',
    entityId: packet.jobId,
    details: {
      packetId: updated.id,
      fingerprint: updated.fingerprint,
      dryRunOnly: true,
      snapshot: updated.packetSnapshot,
    },
  }).catch(() => undefined);

  return { ok: true, packet: updated };
}

export async function cancelAssistedApplyPacket(
  packetId: number,
  now: Date = new Date(),
): Promise<AssistedApplyPacket | null> {
  const packet = await prisma.assistedApplyPacket.findUnique({ where: { id: packetId } });
  if (!packet) return null;
  if (!canTransitionAssistedApply(packet.status as AssistedApplyState, 'CANCELLED')) {
    return packet;
  }
  const updated = await prisma.assistedApplyPacket.update({
    where: { id: packet.id },
    data: { status: 'CANCELLED', cancelledAt: now },
  });
  await recordEvent({
    actor: 'user',
    action: 'assisted_apply.cancelled',
    entityType: 'job',
    entityId: packet.jobId,
    details: { packetId: updated.id },
  }).catch(() => undefined);
  return updated;
}
