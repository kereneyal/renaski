import { Hono } from 'hono';
import { t } from '../../i18n/t';
import {
  dismissFeedbackPrompt,
  FEEDBACK_ARTIFACT_TYPES,
  FEEDBACK_REASON_CODES,
  submitServiceFeedback,
  type FeedbackArtifactType,
  type FeedbackReasonCode,
} from '../../telemetry/feedback';
import { flashRedirect } from '../flash';
function safeReturnPath(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : fallback;
}

export const feedbackRoute = new Hono();

function isArtifactType(v: unknown): v is FeedbackArtifactType {
  return typeof v === 'string' && (FEEDBACK_ARTIFACT_TYPES as readonly string[]).includes(v);
}

function isReasonCode(v: unknown): v is FeedbackReasonCode {
  return typeof v === 'string' && (FEEDBACK_REASON_CODES as readonly string[]).includes(v);
}

feedbackRoute.post('/feedback', async (c) => {
  const form = await c.req.parseBody();
  const returnTo = safeReturnPath(typeof form.returnTo === 'string' ? form.returnTo : '/', '/');
  if (!isArtifactType(form.artifactType)) {
    return flashRedirect(returnTo, 'err', t('http.badId'));
  }
  const rating = Number(form.rating);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return flashRedirect(returnTo, 'err', t('http.badId'));
  }
  const refId = Number(form.artifactRefId);
  const provider =
    form.providerFamily === 'anthropic' ||
    form.providerFamily === 'openai' ||
    form.providerFamily === 'gemini' ||
    form.providerFamily === 'local' ||
    form.providerFamily === 'cli'
      ? form.providerFamily
      : 'other';

  await submitServiceFeedback({
    artifactType: form.artifactType,
    artifactRefId: Number.isFinite(refId) ? refId : null,
    rating,
    reasonCode: isReasonCode(form.reasonCode) ? form.reasonCode : null,
    note: typeof form.note === 'string' ? form.note : null,
    providerFamily: provider,
    promptVersion: typeof form.promptVersion === 'string' ? form.promptVersion : 'v1',
    entryMode: form.entryMode === 'voluntary' ? 'voluntary' : 'prompted',
  });

  return flashRedirect(returnTo, 'ok', t('telemetry.feedback.saved'));
});

feedbackRoute.post('/feedback/dismiss', async (c) => {
  const form = await c.req.parseBody();
  const returnTo = safeReturnPath(typeof form.returnTo === 'string' ? form.returnTo : '/', '/');
  if (isArtifactType(form.artifactType)) {
    await dismissFeedbackPrompt(form.artifactType);
  }
  return c.redirect(returnTo, 303);
});
