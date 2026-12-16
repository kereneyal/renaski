import type { LinkedInScan as LinkedInScanRow, Prisma } from '../generated/prisma/client';
import { recordEvent } from '../audit/store';
import { sanitizeFilename } from '../career/model';
import { confirmedItems, listSources } from '../career/store';
import { prisma } from '../db';
import { generateLinkedInDraft } from './draft';
import {
  computeScanDelta,
  evaluateLinkedInProfile,
  hashLinkedInInput,
  parseLinkedInProfile,
  type CareerMasterCandidateItem,
  type Issue,
  type ParsedLinkedInProfile,
  type ScanDelta,
  type ScoreBreakdown,
} from './model';

/*
 * Component D: ProfileHistoryStore (`src/linkedin/store.ts`).
 * Single writer for `linkedin_scan`. Maintains an append-only local history
 * log of scans (`{ timestamp, overallScore, dimensions, issuesCount, fileHash }`),
 * reconciles every scan against verified Career Master items, and computes
 * score progression deltas across versions.
 */

export interface LinkedInScanRecord {
  id: number;
  version: number;
  filename: string | null;
  fileHash: string;
  rawText: string;
  parsed: ParsedLinkedInProfile;
  totalScore: number;
  dimensions: ScoreBreakdown['dimensions'];
  issues: Issue[];
  issuesCount: number;
  draftHeadline: string | null;
  draftAbout: string | null;
  draftModel: string | null;
  createdAt: Date;
}

function toRecord(row: LinkedInScanRow): LinkedInScanRecord {
  const parsed = (row.parsed ?? {}) as unknown as ParsedLinkedInProfile;
  const dimensions = (row.dimensions ?? {}) as unknown as ScoreBreakdown['dimensions'];
  const issues = Array.isArray(row.issues) ? (row.issues as unknown as Issue[]) : [];
  return {
    id: row.id,
    version: row.version,
    filename: row.filename,
    fileHash: row.fileHash,
    rawText: row.rawText,
    parsed: {
      name: parsed.name ?? '',
      headline: parsed.headline ?? '',
      location: parsed.location ?? null,
      about: parsed.about ?? '',
      experience: Array.isArray(parsed.experience) ? parsed.experience : [],
      skills: Array.isArray(parsed.skills) ? parsed.skills : [],
      education: Array.isArray(parsed.education) ? parsed.education : [],
      certifications: Array.isArray(parsed.certifications) ? parsed.certifications : [],
      links: Array.isArray(parsed.links) ? parsed.links : [],
    },
    totalScore: row.totalScore,
    dimensions,
    issues,
    issuesCount: row.issuesCount,
    draftHeadline: row.draftHeadline,
    draftAbout: row.draftAbout,
    draftModel: row.draftModel,
    createdAt: row.createdAt,
  };
}

async function loadVerifiedCareerMasterCandidates(): Promise<CareerMasterCandidateItem[]> {
  const [items, sources] = await Promise.all([confirmedItems(), listSources()]);
  const sourceById = new Map(sources.map((s) => [s.id, s.filename ?? `Career Master v${s.version}`]));
  return items.map((item) => ({
    id: item.id,
    sourceId: item.sourceId,
    kind: item.kind,
    text: item.text,
    evidenceLevel: item.evidenceLevel,
    status: item.status,
    employer: item.employer,
    role: item.role,
    startDate: item.startDate,
    endDate: item.endDate,
    metrics: item.metrics,
    skills: item.skills,
    sourceName: sourceById.get(item.sourceId) ?? `Career Master v${item.version}`,
  }));
}

export async function listLinkedInScans(limit = 50): Promise<LinkedInScanRecord[]> {
  const rows = await prisma.linkedInScan.findMany({
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  return rows.map(toRecord);
}

export async function getLinkedInScan(id: number): Promise<LinkedInScanRecord | null> {
  const row = await prisma.linkedInScan.findUnique({ where: { id } });
  return row ? toRecord(row) : null;
}

export async function createLinkedInScan(input: {
  rawText: string;
  filename?: string | null;
  fileBytes?: Buffer;
}): Promise<LinkedInScanRecord> {
  const cleanFilename = input.filename ? sanitizeFilename(input.filename) : null;
  const fileHash = hashLinkedInInput(input.fileBytes ?? input.rawText);
  const careerItems = await loadVerifiedCareerMasterCandidates();

  const parsed = parseLinkedInProfile(input.rawText);
  const breakdown = evaluateLinkedInProfile(parsed, careerItems);
  const redactedParsed: ParsedLinkedInProfile = {
    ...parsed,
    name: '',
  };

  const latest = await prisma.linkedInScan.findFirst({
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const version = (latest?.version ?? 0) + 1;

  const row = await prisma.linkedInScan.create({
    data: {
      version,
      filename: cleanFilename,
      fileHash,
      // Privacy: raw uploaded PDF/CSV/text content is never persisted in the database
      rawText: '',
      parsed: redactedParsed as unknown as Prisma.InputJsonValue,
      totalScore: breakdown.totalScore,
      dimensions: breakdown.dimensions as unknown as Prisma.InputJsonValue,
      issues: breakdown.issues as unknown as Prisma.InputJsonValue,
      issuesCount: breakdown.issues.length,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'linkedin.scan.created',
    entityType: 'linkedin_scan',
    entityId: row.id,
    afterRef: fileHash,
    details: {
      version: row.version,
      totalScore: row.totalScore,
      issuesCount: row.issuesCount,
    },
  });

  return toRecord(row);
}

export async function deleteLinkedInScan(id: number): Promise<boolean> {
  const done = await prisma.linkedInScan.deleteMany({ where: { id } });
  if (done.count === 0) return false;
  await recordEvent({
    actor: 'user',
    action: 'linkedin.scan.deleted',
    entityType: 'linkedin_scan',
    entityId: id,
  });
  return true;
}

export async function draftScanHeadlineAndAbout(id: number): Promise<LinkedInScanRecord | null> {
  const scan = await getLinkedInScan(id);
  if (!scan) return null;
  const careerItems = await loadVerifiedCareerMasterCandidates();
  const drafted = await generateLinkedInDraft(scan.parsed, careerItems);

  const updated = await prisma.linkedInScan.update({
    where: { id },
    data: {
      draftHeadline: drafted.headline,
      draftAbout: drafted.about,
      draftModel: drafted.model,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'linkedin.draft.generated',
    entityType: 'linkedin_scan',
    entityId: id,
    model: drafted.model,
    details: { version: scan.version },
  });

  return toRecord(updated);
}

export function deltaForScan(
  selected: LinkedInScanRecord | null,
  history: readonly LinkedInScanRecord[],
): ScanDelta | null {
  if (!selected || history.length < 2) return null;
  const idx = history.findIndex((s) => s.id === selected.id);
  if (idx < 0 || idx + 1 >= history.length) return null;
  const previous = history[idx + 1]!;
  return computeScanDelta(selected, previous);
}
