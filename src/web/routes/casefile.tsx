/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { companyForPage } from '../../employer';
import { getSettings } from '../../settings';
import { loadCaseFile } from '../../casefile/store';
import { caseFileName } from '../../casefile/model';
import { idParam } from '../params';
import { statusLabel } from '../format';
import { dayIn } from '../applications-export';
import { displayZone } from '../display-zone';
import { allStages, parseStageConfig } from '../stage-config';
import { caseView, casefileMarkdown, type StageName } from '../casefile-view';
import { CaseFilePage } from '../pages/casefile';
import type { JobStatus } from '../../generated/prisma/client';

// ADR 1030: a job's case file — read-only, gathered from the modules that own
// each part. The Markdown is a download to this machine; nothing is sent.
export const casefileRoute = new Hono();

async function load(raw: string) {
  const id = idParam(raw);
  if (Number.isNaN(id)) return null;
  const [file, settings] = await Promise.all([loadCaseFile(id), getSettings()]);
  if (!file) return null;
  const stages = allStages(parseStageConfig(settings.pipelineStages));
  const stageName: StageName = (key) => (key === null ? null : (stages.find((s) => s.key === key)?.label ?? key));
  const view = caseView(file, {
    company: companyForPage(file.job.employer, file.job.company),
    statusText: statusLabel(file.job.status as JobStatus),
    stageName,
    today: dayIn(new Date(), displayZone()),
  });
  return { view, stageName };
}

casefileRoute.get('/jobs/:id/file.md', async (c) => {
  const loaded = await load(c.req.param('id'));
  if (!loaded) return c.notFound();
  return c.body(casefileMarkdown(loaded.view, loaded.stageName), 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="${caseFileName(loaded.view.file.job.id, loaded.view.file.job.title)}"`,
  });
});

casefileRoute.get('/jobs/:id/file', async (c) => {
  const loaded = await load(c.req.param('id'));
  if (!loaded) return c.notFound();
  return c.html(<CaseFilePage view={loaded.view} stageName={loaded.stageName} />);
});
