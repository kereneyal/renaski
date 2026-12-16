/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { ANSWER_LANGUAGES, ANSWER_STATUSES, ANSWER_TOPICS, parseClaimIds, type AnswerFields, type AnswerMove, type AnswerStatus } from '../../answers/model';
import { AnswerError, answerCounts, answerReview, createAnswer, editAnswer, getAnswer, listAnswers, moveAnswer, toAnswerRecord } from '../../answers/store';
import { AnswerDetailPage, AnswerNewPage, AnswersPage } from '../pages/answers';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { idParam } from '../params';
import { t } from '../../i18n/t';

/*
 * The approved-answers library's pages (ADR 1013). Every POST is the
 * person's own act. Nothing here sends an answer anywhere: an approved one is
 * copied by the person into the form it is for.
 */

export const answersRoute = new Hono();

const AnswerFormSchema = z.object({
  question: z.string(),
  topic: z.enum(ANSWER_TOPICS),
  language: z.enum(ANSWER_LANGUAGES).default('en'),
  text: z.string(),
  claimIds: z.string().optional(),
  sensitive: z.literal('1').optional(),
  version: z.coerce.number().int().optional(),
});

const fieldsFrom = (form: z.infer<typeof AnswerFormSchema>): AnswerFields => ({
  question: form.question,
  topic: form.topic,
  language: form.language,
  text: form.text,
  claimIds: parseClaimIds(form.claimIds ?? ''),
  sensitive: form.sensitive === '1',
});

const REFUSAL = { not_found: 'answers.flash.notFound', not_allowed: 'answers.flash.notAllowed', stale: 'answers.flash.stale', blocked: 'answers.flash.blocked' } as const;

answersRoute.get('/answers', async (c) => {
  const raw = c.req.query('status');
  const status: AnswerStatus | 'all' = raw === 'all' ? 'all' : (ANSWER_STATUSES as readonly string[]).includes(raw ?? '') ? (raw as AnswerStatus) : 'approved';
  const [answers, counts] = await Promise.all([listAnswers(status === 'all' ? {} : { status }), answerCounts()]);
  return c.html(<AnswersPage answers={answers} status={status} counts={counts} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

answersRoute.get('/answers/new', (c) => c.html(<AnswerNewPage flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() }));

answersRoute.post('/answers', async (c) => {
  const parsed = AnswerFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect('/answers/new', 'err', t('answers.flash.invalid'));
  try {
    const row = await createAnswer(fieldsFrom(parsed.data));
    return flashRedirect(`/answers/${row.id}`, 'ok', t('answers.flash.added'));
  } catch {
    return flashRedirect('/answers/new', 'err', t('answers.flash.invalid'));
  }
});

answersRoute.get('/answers/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const answer = Number.isNaN(id) ? null : await getAnswer(id);
  if (!answer) return c.notFound();
  const record = toAnswerRecord(answer);
  // The gate is read on every view: a claim verified or retired since changes what the button may do.
  const review = record.status === 'retired' ? null : await answerReview(record);
  return c.html(<AnswerDetailPage answer={answer} review={review} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

answersRoute.post('/answers/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/answers/${id}`;
  const parsed = AnswerFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success || parsed.data.version === undefined) return flashRedirect(back, 'err', t('answers.flash.invalid'));
  try {
    const { unapproved } = await editAnswer(id, fieldsFrom(parsed.data), parsed.data.version);
    return flashRedirect(back, 'ok', t(unapproved ? 'answers.flash.savedUnapproved' : 'answers.flash.saved'));
  } catch (err) {
    if (err instanceof AnswerError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('answers.flash.invalid'));
  }
});

const MoveSchema = z.object({ move: z.enum(['approve', 'retire', 'restore']), version: z.coerce.number().int() });

answersRoute.post('/answers/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/answers/${id}`;
  const parsed = MoveSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('answers.flash.invalid'));
  try {
    await moveAnswer(id, parsed.data.move as AnswerMove, parsed.data.version);
  } catch (err) {
    if (err instanceof AnswerError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect(back, 'ok', t(`answers.flash.${parsed.data.move}`));
});
