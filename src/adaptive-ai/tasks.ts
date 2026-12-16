import type { AiTask } from '../ai-tasks';

/*
 * What each task asks of a model (ADR 1060). Pure. The tasks are the six of
 * ADR 0060 (`ai-tasks.ts`), so the adaptive engine routes the same units the
 * AI tab already shows; the sizes are what the prompts in this repo send and
 * expect back, rounded up.
 */

export type TaskLanguage = 'en' | 'he';

export interface TaskNeeds {
  /** 1 = a short structured verdict, 3 = a long reading of several texts. */
  complexity: 1 | 2 | 3;
  json: boolean;
  /** Prompt tokens a typical call sends. */
  inputTokens: number;
  outputTokens: number;
  web: boolean;
}

const TASK_NEEDS: Record<AiTask, TaskNeeds> = {
  scoring: { complexity: 1, json: true, inputTokens: 4_000, outputTokens: 600, web: false },
  'resume-read': { complexity: 2, json: true, inputTokens: 8_000, outputTokens: 3_000, web: false },
  analysis: { complexity: 3, json: true, inputTokens: 18_000, outputTokens: 6_000, web: false },
  letters: { complexity: 3, json: false, inputTokens: 8_000, outputTokens: 1_500, web: false },
  verify: { complexity: 2, json: true, inputTokens: 6_000, outputTokens: 2_000, web: true },
  screening: { complexity: 2, json: true, inputTokens: 10_000, outputTokens: 3_000, web: false },
};

/** Hebrew takes two to three times the tokens per word (stories/pack.ts:packBudget); the output grows with it. */
export function needsFor(task: AiTask, language: TaskLanguage): TaskNeeds {
  const base = TASK_NEEDS[task];
  return language === 'he' ? { ...base, outputTokens: Math.round(base.outputTokens * 2.5) } : base;
}
