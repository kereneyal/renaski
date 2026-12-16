/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { parseFormLines, planFill, type ApprovedAnswer } from '../../forms/fill-preview';
import { FormPreviewPage } from '../pages/form-preview';

// ADR 1024 (backlog 30): the form preview. It reads what the person typed and
// answers with a page. It stores nothing, logs nothing, opens no form and
// submits nothing. Approved answers come from the answers library once it is
// on main; until then there are none, and every field is left for the person.
export const formPreviewRoute = new Hono();

/** Approved answers for the preview. The answers library is not on main yet, so there are none. */
function approvedAnswers(): ApprovedAnswer[] {
  return [];
}

formPreviewRoute.get('/forms', (c) => c.html(<FormPreviewPage fields="" planned={null} left={0} answerCount={approvedAnswers().length} />));

formPreviewRoute.post('/forms/preview', async (c) => {
  const form = await c.req.parseBody();
  const fields = typeof form.fields === 'string' ? form.fields : '';
  const { fields: parsed, left } = parseFormLines(fields);
  const answers = approvedAnswers();
  return c.html(<FormPreviewPage fields={fields} planned={planFill(parsed, answers)} left={left} answerCount={answers.length} />);
});
