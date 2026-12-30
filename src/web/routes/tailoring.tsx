/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { prisma } from '../../db';
import { companyForPage } from '../../employer';
import { verifiedClaims } from '../../claims/store';
import { listMatchesForJob } from '../../resume/store';
import { readKeywords } from '../../resume/prompts';
import { tailoring } from '../../tailoring/model';
import { assembleDraft, backedTerms, draftCandidates, draftMarkdown, groupCandidates, type DraftSelection, type UsableItem } from '../../tailoring/draft';
import { careerLines } from '../../career/model';
import { confirmedItems } from '../../career/store';
import { toStringArray } from '../../text-utils';
import { idParam } from '../params';
import { shownMatch } from '../job-tabs';
import { TailoringPage } from '../pages/tailoring';
import { prepareFeedbackPrompt } from '../../telemetry/feedback';
import { emitFeatureUsedTelemetry } from '../../telemetry/hooks';
import { TailoringDraftPage, type DraftResult } from '../pages/tailoring-draft';

// ADR 1032: a job's tailoring workspace — the latest comparison's keyword gaps,
// the verified claims behind each, and a draft quoted from those claims. Read
// only: nothing here edits the resume, saves a version, or spends AI.
export const tailoringRoute = new Hono();

tailoringRoute.get('/jobs/:id/tailoring', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const [job, matches, claims, careerItems] = await Promise.all([
    prisma.job.findUnique({ where: { id }, select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } }),
    listMatchesForJob(id),
    verifiedClaims(),
    confirmedItems(),
  ]);
  if (!job) return c.notFound();
  const choices = matches.filter((m) => !m.draft);
  const match = shownMatch(choices, idParam(c.req.query('match')), null);
  const claimText = new Map(claims.map((cl) => [cl.id, cl.canonicalText]));
  const view = match ? tailoring(readKeywords(match.keywords), job.title, claims) : null;
  const feedbackAllowed = view !== null ? await prepareFeedbackPrompt('tailoring') : false;
  return c.html(
    <TailoringPage
      job={{ id: job.id, title: job.title, company: companyForPage(job.employer, job.company) }}
      choices={choices.map((m) => ({ id: m.id, resumeName: m.resume.name, resumeVersion: m.resumeVersion, score: m.matchScore, createdAt: m.createdAt }))}
      matchId={match?.id ?? null}
      view={view}
      career={view ? careerLines(view.gaps.map((g) => g.term), careerItems) : []}
      claimText={claimText}
      verifiedCount={claims.length}
      feedbackAllowed={feedbackAllowed}
    />,
  );
});

// ADR 1040: the evidence-backed tailoring draft builder. The person ticks the
// Career Master items to include and adjusts each phrasing; the result is a
// draft they copy, download, or carry to the Tailor page by an explicit
// action. Nothing here edits a resume, stores the draft, spends AI, or sends
// anything. The `usableAsResumeFact` gate runs again at assembly, so a
// target/KPI/proposal/gap can never reach a line however the form was filled.

interface DraftContext {
  job: { id: number; title: string; company: string };
  matchId: number;
  careerItems: UsableItem[];
  gapTerms: string[];
}

async function loadDraftContext(id: number, matchQuery: number): Promise<DraftContext | null> {
  const [job, matches, careerItems] = await Promise.all([
    prisma.job.findUnique({ where: { id }, select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } }),
    listMatchesForJob(id),
    confirmedItems(),
  ]);
  if (!job) return null;
  const match = shownMatch(matches.filter((m) => !m.draft), matchQuery, null);
  if (!match) return null;
  const view = tailoring(readKeywords(match.keywords), job.title, await verifiedClaims());
  return {
    job: { id: job.id, title: job.title, company: companyForPage(job.employer, job.company) },
    matchId: match.id,
    careerItems,
    gapTerms: view.gaps.map((g) => g.term),
  };
}

/** The gaps a draft is built against, as the pure candidate builder needs them (term + level), from stored gap terms. */
function gapsFor(ctx: DraftContext) {
  // draftCandidates reads term/requirement/primary only; the rest of Gap is not needed for the offer.
  return ctx.gapTerms.map((term) => ({ term, requirement: 'must' as const, status: 'add' as const, primary: false, state: 'unbacked' as const, claimIds: [], privateIds: [] }));
}

/** Read the builder form: the ticked items with their edited phrasings, and the ticked skills-line terms. */
async function readSelection(c: Context): Promise<{ selections: DraftSelection[]; skillTerms: string[] }> {
  const form = await c.req.parseBody({ all: true });
  const ids = toStringArray(form.include)
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n));
  const selections: DraftSelection[] = [...new Set(ids)].map((itemId) => {
    const raw = form[`text_${itemId}`];
    return { itemId, text: typeof raw === 'string' ? raw : Array.isArray(raw) ? String(raw[0] ?? '') : '' };
  });
  return { selections, skillTerms: toStringArray(form.skill) };
}

tailoringRoute.get('/jobs/:id/tailoring/draft', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const ctx = await loadDraftContext(id, idParam(c.req.query('match')));
  if (!ctx) return c.notFound();
  const offers = groupCandidates(draftCandidates(gapsFor(ctx), ctx.careerItems));
  return c.html(<TailoringDraftPage job={ctx.job} matchId={ctx.matchId} offers={offers} skillTerms={backedTerms(gapsFor(ctx), ctx.careerItems)} result={null} />);
});

tailoringRoute.post('/jobs/:id/tailoring/draft', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const ctx = await loadDraftContext(id, idParam(c.req.query('match')));
  if (!ctx) return c.notFound();
  const { selections, skillTerms } = await readSelection(c);
  const draft = assembleDraft({ selections, skillTerms, gapTerms: ctx.gapTerms, items: ctx.careerItems });
  const result: DraftResult = { draft, selections, skillTerms };
  const offers = groupCandidates(draftCandidates(gapsFor(ctx), ctx.careerItems));
  void emitFeatureUsedTelemetry('tailoring');
  return c.html(<TailoringDraftPage job={ctx.job} matchId={ctx.matchId} offers={offers} skillTerms={backedTerms(gapsFor(ctx), ctx.careerItems)} result={result} />);
});

tailoringRoute.post('/jobs/:id/tailoring/draft.md', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const ctx = await loadDraftContext(id, idParam(c.req.query('match')));
  if (!ctx) return c.notFound();
  const { selections, skillTerms } = await readSelection(c);
  const draft = assembleDraft({ selections, skillTerms, gapTerms: ctx.gapTerms, items: ctx.careerItems });
  const body = draftMarkdown(draft, { title: ctx.job.title, company: ctx.job.company });
  void emitFeatureUsedTelemetry('pack_export');
  return c.body(body, 200, {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': `attachment; filename="tailoring-draft-${id}.md"`,
  });
});
