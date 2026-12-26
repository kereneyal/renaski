/** @jsxImportSource hono/jsx */
import { t } from '../../i18n/t';
import {
  FEEDBACK_REASON_CODES,
  type FeedbackArtifactType,
} from '../../telemetry/feedback';

export interface FeedbackWidgetProps {
  artifactType: FeedbackArtifactType;
  artifactRefId?: number | null;
  providerFamily?: 'anthropic' | 'openai' | 'gemini' | 'local' | 'cli' | 'other';
  promptVersion?: string;
  returnTo: string;
  promptAllowed?: boolean;
}

/**
 * Lightweight, non-blocking contextual service-quality feedback widget (ADR 1075).
 * Free-text note stays strictly local on the user's computer.
 * When `promptAllowed` is false (session/cooldown cap reached), renders only a collapsed
 * voluntary disclosure so users can still leave feedback anytime without prompt fatigue.
 */
export function FeedbackWidget(props: FeedbackWidgetProps) {
  const {
    artifactType,
    artifactRefId,
    providerFamily = 'other',
    promptVersion = 'v1',
    returnTo,
    promptAllowed = true,
  } = props;

  const formBody = (
    <form method="post" action="/feedback" class="space-y-3">
      <input type="hidden" name="artifactType" value={artifactType} />
      {artifactRefId != null && (
        <input type="hidden" name="artifactRefId" value={String(artifactRefId)} />
      )}
      <input type="hidden" name="providerFamily" value={providerFamily} />
      <input type="hidden" name="promptVersion" value={promptVersion} />
      <input type="hidden" name="entryMode" value={promptAllowed ? 'prompted' : 'voluntary'} />
      <input type="hidden" name="returnTo" value={returnTo} />

      <fieldset>
        <legend class="sr-only">{t('telemetry.feedback.ratingLabel')}</legend>
        <div class="flex flex-wrap gap-2" role="radiogroup" aria-label={t('telemetry.feedback.ratingLabel')}>
          {[1, 2, 3, 4, 5].map((n) => (
            <label
              key={n}
              class="inline-flex items-center gap-1.5 rounded-lg border border-rule bg-surface px-3 py-1.5 cursor-pointer hover:border-accent has-[:checked]:border-accent has-[:checked]:bg-accent/10 focus-within:ring-2 focus-within:ring-accent"
            >
              <input
                type="radio"
                name="rating"
                value={String(n)}
                required
                class="accent-accent"
              />
              <span class="font-medium text-ink">{n}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for={`fb-reason-${artifactType}`} class="block text-meta text-ink-muted mb-1">
            {t('telemetry.feedback.reasonLabel')}
          </label>
          <select
            id={`fb-reason-${artifactType}`}
            name="reasonCode"
            class="w-full rounded-lg border border-rule bg-surface px-3 py-1.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <option value="">{t('telemetry.feedback.reason.none')}</option>
            {FEEDBACK_REASON_CODES.map((code) => (
              <option key={code} value={code}>
                {t(`telemetry.feedback.reason.${code}`)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label for={`fb-note-${artifactType}`} class="block text-meta text-ink-muted mb-1">
            {t('telemetry.feedback.noteLabel')}
          </label>
          <input
            id={`fb-note-${artifactType}`}
            type="text"
            name="note"
            maxLength={500}
            class="w-full rounded-lg border border-rule bg-surface px-3 py-1.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>
      </div>

      <button
        type="submit"
        class="rounded-lg bg-accent px-3.5 py-1.5 text-meta font-medium text-white hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {t('telemetry.feedback.submit')}
      </button>
    </form>
  );

  if (!promptAllowed) {
    return (
      <details class="mt-4 rounded-xl border border-rule bg-surface-muted/30 p-3 text-meta">
        <summary class="cursor-pointer font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded">
          {t('telemetry.feedback.voluntary')}
        </summary>
        <div class="mt-3">{formBody}</div>
      </details>
    );
  }

  return (
    <aside
      class="mt-4 rounded-xl border border-rule bg-surface-muted/40 p-4 text-sm"
      aria-label={t('telemetry.feedback.title')}
    >
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p class="font-medium text-ink">{t('telemetry.feedback.title')}</p>
        <form method="post" action="/feedback/dismiss">
          <input type="hidden" name="artifactType" value={artifactType} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <button
            type="submit"
            class="text-meta text-ink-muted hover:text-ink underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-1 py-0.5"
          >
            {t('telemetry.feedback.dismiss')}
          </button>
        </form>
      </div>
      {formBody}
    </aside>
  );
}
