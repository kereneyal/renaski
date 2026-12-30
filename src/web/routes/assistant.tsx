/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { MAX_QUESTION_CHARS } from '../../assistant/intent';
import { EMPTY_CONTEXT } from '../../assistant/answer';
import { answerQuestion, readContext, type Reply } from '../assistant-run';
import { AssistantPage, Exchange } from '../pages/assistant';
import { idParam } from '../params';
import { logger } from '../../logger';

// ADR 1084: the conversational assistant. Read-only: a question is answered
// from this install's records (web/assistant-run.ts) and nothing is written,
// sent or stored — the conversation lives in the browser tab. A GET shows the
// page; a POST answers one question, as a whole page for a form without a
// script, or as the exchange's fragment and the next context for the script.
export const assistantRoute = new Hono();

function pageJobOf(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const id = idParam(raw);
  return Number.isNaN(id) ? null : id;
}

assistantRoute.get('/assistant', (c) => c.html(<AssistantPage reply={null} failed={false} empty={false} context={EMPTY_CONTEXT} pageJob={pageJobOf(c.req.query('job'))} />));

assistantRoute.post('/assistant', async (c) => {
  const form = await c.req.parseBody();
  const question = typeof form.question === 'string' ? form.question.trim().slice(0, MAX_QUESTION_CHARS) : '';
  const context = readContext(form.context);
  const pageJob = pageJobOf(form.job);
  const wantsFragment = (c.req.header('accept') ?? '').includes('application/json');
  if (question.length === 0) {
    if (wantsFragment) return c.json({ error: 'empty' }, 400);
    return c.html(<AssistantPage reply={null} failed={false} empty context={context} pageJob={pageJob} />, 400);
  }
  let reply: Reply;
  try {
    reply = await answerQuestion(question, context, pageJob);
  } catch (err) {
    // The error's kind only: a question or a record never reaches the log.
    logger.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'assistant: could not answer');
    if (wantsFragment) return c.json({ error: 'failed' }, 500);
    return c.html(<AssistantPage reply={null} failed empty={false} context={context} pageJob={pageJob} />, 500);
  }
  if (wantsFragment) return c.json({ html: String(await (<Exchange reply={reply} />).toString()), context: reply.context });
  return c.html(<AssistantPage reply={reply} failed={false} empty={false} context={reply.context} pageJob={pageJob} />);
});
