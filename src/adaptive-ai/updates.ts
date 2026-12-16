import { LOCAL_CATALOG, localCandidate } from './catalog';
import { beats, type BenchResult } from './benchmark';
import type { HardwareProfile } from './hardware';
import { fitScore, recommendLocal } from './select';
import { needsFor, type TaskLanguage } from './tasks';
import type { AiTask } from '../ai-tasks';

/*
 * Better models, found and adopted with the person's yes (ADR 1060).
 *
 * The check is pure and free: the catalog against what this machine runs.
 * Adopting is a fixed sequence with its I/O injected, so every step and
 * every refusal is tested on fakes:
 *
 *   opted in? → this model approved? → a local engine present? → room on
 *   disk? → download → verify (listed, digest as published) → benchmark
 *   (beats the incumbent) → wait until no task is running → activate
 *
 * and after activation a watch over its gate results rolls back to the
 * previous model when it fails too often. Rules held here, not in prompts:
 * - Nothing downloads without the update opt-in AND an approval of that
 *   exact model; the opt-in alone allows only the check.
 * - Software is never installed: with no local engine the proposal says
 *   so and stops.
 * - A model is never activated while a task runs; it waits (`ready`).
 * - Nothing is deleted. A rejected model stays on disk and the person is
 *   told how to remove it; the previous model is never removed.
 * - "Activate" is the adaptive engine's own choice of model, never the
 *   product's engine chain (AppSettings.aiEngine) — the POC leaves that alone.
 */

export interface UpdateSettings {
  /** The person's opt-in to periodic checks and to being offered downloads. */
  optIn: boolean;
  checkEveryDays: number;
  lastCheckedAt: Date | null;
  /** Models the person approved, one by one, for download and activation. */
  approvedModels: readonly string[];
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { optIn: false, checkEveryDays: 7, lastCheckedAt: null, approvedModels: [] };

const DAY_MS = 86_400_000;

export function updateCheckDue(now: Date, s: UpdateSettings): boolean {
  if (!s.optIn) return false;
  return s.lastCheckedAt === null || now.getTime() - s.lastCheckedAt.getTime() >= s.checkEveryDays * DAY_MS;
}

export interface UpgradeProposal {
  model: string;
  /** The model it would take over from for these tasks; null when nothing local covers them now. */
  replaces: string | null;
  tasks: { task: AiTask; language: TaskLanguage }[];
  downloadGb: number;
}

/**
 * Catalog models this machine can run that score higher than the best
 * installed model for at least one task, grouped by model.
 */
export function findUpgrades(profile: HardwareProfile, installed: readonly string[]): UpgradeProposal[] {
  const byModel = new Map<string, UpgradeProposal>();
  for (const rec of recommendLocal(profile, installed)) {
    if (rec.model === null || rec.installed) continue;
    const needs = needsFor(rec.task, rec.language);
    let incumbent: { model: string; score: number } | null = null;
    for (const m of installed) {
      const score = fitScore(localCandidate(m, profile, true), needs, rec.language);
      if (!incumbent || score > incumbent.score) incumbent = { model: m, score };
    }
    if (incumbent && rec.score !== null && rec.score <= incumbent.score) continue;
    const entry = LOCAL_CATALOG.find((e) => e.model === rec.model)!;
    const p = byModel.get(rec.model) ?? { model: rec.model, replaces: incumbent?.model ?? null, tasks: [], downloadGb: entry.downloadGb };
    p.tasks.push({ task: rec.task, language: rec.language });
    byModel.set(rec.model, p);
  }
  return [...byModel.values()].sort((a, b) => b.tasks.length - a.tasks.length || a.downloadGb - b.downloadGb);
}

export type UpdateRefusal = 'not-opted-in' | 'not-approved' | 'no-engine' | 'no-space';

export type UpdateState =
  | { phase: 'refused'; model: string; reason: UpdateRefusal }
  | { phase: 'rolled-back'; model: string; restored: string | null; reason: 'download-failed' | 'verify-failed' | 'benchmark' | 'failing-after-activation'; note: string }
  | { phase: 'ready'; model: string; previous: string | null; bench: BenchResult }
  | { phase: 'active'; model: string; previous: string | null; bench: BenchResult };

export interface UpdateIo {
  hasLocalEngine(): Promise<boolean>;
  freeDiskGb(): Promise<number>;
  /** Pull through the local engine (Ollama's own pull); the digest it reports, or null on failure. */
  pull(model: string): Promise<{ digest: string } | null>;
  /** The digest the registry publishes for this tag; null when unknown. */
  publishedDigest(model: string): Promise<string | null>;
  listInstalled(): Promise<string[]>;
  benchmark(model: string): Promise<BenchResult>;
  activeTasks(): number;
  /** Make this the adaptive engine's model. */
  activate(model: string | null): Promise<void>;
}

/** Disk to keep free beyond the download itself. */
const DISK_HEADROOM = 1.2;

export async function adoptUpgrade(
  proposal: UpgradeProposal,
  settings: UpdateSettings,
  incumbentBench: BenchResult | null,
  io: UpdateIo,
): Promise<UpdateState> {
  const { model } = proposal;
  if (!settings.optIn) return { phase: 'refused', model, reason: 'not-opted-in' };
  if (!settings.approvedModels.includes(model)) return { phase: 'refused', model, reason: 'not-approved' };
  if (!(await io.hasLocalEngine())) return { phase: 'refused', model, reason: 'no-engine' };
  if ((await io.freeDiskGb()) < proposal.downloadGb * DISK_HEADROOM) return { phase: 'refused', model, reason: 'no-space' };

  const keep = `The previous model (${proposal.replaces ?? 'none'}) stays active.`;
  const pulled = await io.pull(model);
  if (pulled === null) return { phase: 'rolled-back', model, restored: proposal.replaces, reason: 'download-failed', note: keep };

  const published = await io.publishedDigest(model);
  const listed = (await io.listInstalled()).includes(model);
  if (!listed || (published !== null && published !== pulled.digest)) {
    return { phase: 'rolled-back', model, restored: proposal.replaces, reason: 'verify-failed', note: `${keep} The download is left on disk: \`ollama rm ${model}\` removes it.` };
  }

  const bench = await io.benchmark(model);
  if (!beats(bench, incumbentBench)) {
    return { phase: 'rolled-back', model, restored: proposal.replaces, reason: 'benchmark', note: `${keep} It passed ${Math.round(bench.passRate * 100)}% of the checks. \`ollama rm ${model}\` removes it.` };
  }
  return activateWhenIdle({ phase: 'ready', model, previous: proposal.replaces, bench }, io);
}

/** A ready model is activated only once no task runs; until then it stays ready, and the next call tries again. */
export async function activateWhenIdle(state: UpdateState, io: Pick<UpdateIo, 'activeTasks' | 'activate'>): Promise<UpdateState> {
  if (state.phase !== 'ready' || io.activeTasks() > 0) return state;
  await io.activate(state.model);
  return { phase: 'active', model: state.model, previous: state.previous, bench: state.bench };
}

/** Recent answers the gates judged, newest last. */
export interface GateOutcome {
  pass: boolean;
}

/** How many recent answers the watch reads, and the failure share that rolls back. */
const WATCH_WINDOW = 10;
const WATCH_MIN = 5;
const WATCH_FAIL_SHARE = 0.4;

export async function watchActive(state: UpdateState, recent: readonly GateOutcome[], io: Pick<UpdateIo, 'activeTasks' | 'activate'>): Promise<UpdateState> {
  if (state.phase !== 'active') return state;
  const window = recent.slice(-WATCH_WINDOW);
  if (window.length < WATCH_MIN) return state;
  const failShare = window.filter((r) => !r.pass).length / window.length;
  if (failShare < WATCH_FAIL_SHARE) return state;
  // A rollback swaps a model too: it waits for idle like an activation does.
  if (io.activeTasks() > 0) return state;
  await io.activate(state.previous);
  return {
    phase: 'rolled-back',
    model: state.model,
    restored: state.previous,
    reason: 'failing-after-activation',
    note: `${Math.round(failShare * 100)}% of its last ${window.length} answers failed the checks.`,
  };
}
