import { Hono } from 'hono';
import { prisma } from '../../db';
import { reviewLetterClaims } from '../../claim-review/review';
import { reviewedHash } from '../../claim-review/model';
import { getCoverLetter, getResume } from '../../resume/store';
import { idParam } from '../params';
import { claimRun, startRun, updateRun } from '../target-runs';
import { runFailure } from '../run-failure';
import { t } from '../../i18n/t';

/*
 * The independent claim review of a cover letter (ADR 1019): one AI call
 * on the shared progress page, then back to the letter. It changes nothing
 * about the letter; it stores what a second reader found.
 */

export const claimReviewRoute = new Hono();

claimReviewRoute.post('/jobs/:id/cover/:letterId/claims', async (c) => {
  const id = idParam(c.req.param('id'));
  const letterId = idParam(c.req.param('letterId'));
  if (!Number.isFinite(id) || !Number.isFinite(letterId)) return c.text(t('http.badId'), 400);
  const letter = await getCoverLetter(letterId);
  if (!letter || letter.jobId !== id) return c.text(t('http.notFound'), 404);
  const [job, resume] = await Promise.all([prisma.job.findUnique({ where: { id }, select: { title: true } }), getResume(letter.resumeId)]);
  if (!job || !resume) return c.text(t('http.notFound'), 404);
  const text = letter.editedText ?? letter.text;
  const back = `/jobs/${id}?letter=${letterId}#claim-review`;
  // The same text asked twice joins the first run.
  const { run, joined } = claimRun(`claims:${letterId}:${reviewedHash(text).slice(0, 16)}`, {
    steps: ['claims'],
    jobTitle: job.title,
    resumeName: resume.name,
    jobId: id,
    heading: { running: t('claimReview.run.running'), failed: t('claimReview.run.failed') },
    backUrl: `/jobs/${id}?letter=${letterId}#cover-letter`,
    backLabel: t('claimReview.run.back'),
  });
  if (joined) return c.redirect(`/target/runs/${run.id}`, 303);
  startRun(run.id, async () => {
    let reason = '';
    const row = await reviewLetterClaims({ id: letterId, jobId: id, text, resumeText: resume.text }, (r) => {
      reason = r;
    });
    updateRun(
      run.id,
      row
        ? { stage: 'done', resultUrl: back, flash: row.needsLook > 0 ? t('claimReview.flash.needsLook', { n: row.needsLook }) : t('claimReview.flash.clean') }
        : { stage: 'error', error: runFailure(t('claimReview.run.what'), reason, t('claimReview.run.next')) },
    );
  });
  return c.redirect(`/target/runs/${run.id}`, 303);
});
