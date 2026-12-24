import type { MessageKey } from '../i18n/catalog';
import { t } from '../i18n/t';
import type { RunView } from '../local-ai/runs';
import { gigabytes, type FailureKind, type PullStep } from '../local-ai/setup';

/*
 * The guided local set-up in words (ADR 1072): one sentence for each step
 * and each failure, with no address, port or command in any of them. The
 * card and the state answer `public/local-ai-setup.mjs` reads share them.
 */

const STEP: Record<PullStep, MessageKey> = {
  preparing: 'localAi.step.preparing',
  downloading: 'localAi.step.downloading',
  verifying: 'localAi.step.verifying',
  finishing: 'localAi.step.finishing',
  done: 'localAi.step.verifying',
};

const FAILURE: Record<FailureKind, MessageKey> = {
  disk: 'localAi.fail.disk',
  network: 'localAi.fail.network',
  unavailable: 'localAi.fail.unavailable',
  notFound: 'localAi.fail.notFound',
  notLoaded: 'localAi.fail.notLoaded',
  other: 'localAi.fail.other',
};

/** What the run is doing now, or how it ended, as one sentence. */
export function runLine(run: RunView): string {
  if (run.phase === 'ready') return t('localAi.ready');
  if (run.phase === 'cancelled') return t('localAi.cancelled');
  if (run.phase === 'failed') return t(FAILURE[run.failure ?? 'other']);
  if (run.phase === 'verifying') return t('localAi.step.verifying');
  if (run.step === 'downloading' && run.total > 0) {
    return t('localAi.step.downloadingOf', { done: gigabytes(run.completed), total: gigabytes(run.total) });
  }
  return t(STEP[run.step]);
}

/** The JSON the page polls while a run is in flight. */
export function runState(run: RunView | null): { phase: string; percent: number | null; line: string } {
  if (!run) return { phase: 'none', percent: null, line: '' };
  return { phase: run.phase, percent: run.percent, line: runLine(run) };
}
