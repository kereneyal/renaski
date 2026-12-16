/** @jsxImportSource hono/jsx */
import { AtsType } from '../../generated/prisma/client';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { prisma } from '../../db';
import { recordEvent } from '../../audit/store';
import { recordCronRun, type CronStats } from '../../jobs/cron-run';
import { knownIds } from '../../jobs/dismissed-store';
import { runImportJob } from '../../jobs/import-job';
import { logger } from '../../logger';
import { MAX_EML_BYTES, MAX_EML_FILES, parseEml } from '../../mail/eml';
import { candidateJob, extractCandidates, mailJobId } from '../../mail/extract';
import { t } from '../../i18n/t';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { summarizeImport } from '../import-summary';
import { dropMails, getMails, pickId, stashMails, type MailFile } from '../mail-stash';
import { MailImportPage, MailReviewPage } from '../pages/job-email';
import { claimRun, findLiveRun, startRun, updateRun } from '../target-runs';

/*
 * /jobs/email — saved mails (.eml) the user brings (ADR 1027). Upload →
 * the candidates each mail offers, with their confidence and reasons, for the
 * person to tick, correct and pick → the picked ones through the import's
 * pipeline (`runImportJob`) into one source, "Email". No mailbox is opened, no
 * link is followed and nothing is sent: the mails are read in memory and
 * forgotten.
 */

/** The source every mail's postings go into. A token `import.ts`'s slugs never produce, so a file import cannot land in it by name. */
const MAIL_SOURCE_TOKEN = 'mail:eml';
const MAX_FILE_NAME_CHARS = 120;
const MAX_TITLE_CHARS = 150;
const MAX_COMPANY_CHARS = 80;
/** The files plus what a multipart body wraps around them. */
const BODY_SLACK_BYTES = 256 * 1024;
const MAX_BODY_BYTES = MAX_EML_FILES * MAX_EML_BYTES + BODY_SLACK_BYTES;
const GONE = 'mail.gone' as const;

export const jobsEmailRoute = new Hono();

async function mailSource(): Promise<{ id: number; name: string } | null> {
  return prisma.company.findUnique({ where: { atsType_atsToken: { atsType: AtsType.IMPORT, atsToken: MAIL_SOURCE_TOKEN } }, select: { id: true, name: true } });
}

jobsEmailRoute.get('/jobs/email', (c) =>
  c.html(<MailImportPage flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() }),
);

const asFiles = (value: unknown): File[] => (Array.isArray(value) ? value : [value]).filter((f): f is File => f instanceof File && !(f.size === 0 && f.name === ''));

jobsEmailRoute.post(
  '/jobs/email',
  bodyLimit({ maxSize: MAX_BODY_BYTES, onError: () => flashRedirect('/jobs/email', 'err', t('mail.tooMuch', { n: MAX_EML_FILES, mb: MAX_EML_BYTES / 1024 / 1024 })) }),
  async (c) => {
    const form = await c.req.parseBody({ all: true });
    const files = asFiles(form.files);
    if (files.length === 0) return flashRedirect('/jobs/email', 'err', t('mail.chooseFiles'));
    if (files.length > MAX_EML_FILES) return flashRedirect('/jobs/email', 'err', t('mail.tooMany', { n: MAX_EML_FILES }));
    const read: MailFile[] = [];
    for (const file of files) {
      // A file name is the sender's text: cut before it is shown.
      const name = file.name.slice(0, MAX_FILE_NAME_CHARS);
      const blank = { name, subject: '', sender: null, date: null, candidates: [], ignored: 0, over: 0 };
      if (file.size === 0) {
        read.push({ ...blank, note: 'empty' });
        continue;
      }
      if (file.size > MAX_EML_BYTES) {
        read.push({ ...blank, note: 'too-large' });
        continue;
      }
      const mail = parseEml(new Uint8Array(await file.arrayBuffer()));
      const found = extractCandidates(mail);
      read.push({
        name,
        subject: mail.subject,
        sender: mail.from?.domain ?? null,
        date: mail.date,
        ...found,
        note: found.candidates.length === 0 ? 'no-links' : null,
      });
    }
    const stash = stashMails(read);
    return c.redirect(`/jobs/email/${stash.id}`, 303);
  },
);

jobsEmailRoute.get('/jobs/email/:token', async (c) => {
  const stash = getMails(c.req.param('token'));
  if (!stash) return flashRedirect('/jobs/email', 'err', t(GONE));
  const source = await mailSource();
  const ids = stash.files.flatMap((f) => f.candidates.map((cand) => mailJobId(cand.key)));
  // What an earlier upload stored already, a dismissal the cleanup deleted included (#474): shown, and unticked.
  const known = source ? await knownIds(source.id, ids) : new Set<string>();
  return c.html(<MailReviewPage stash={stash} known={known} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const field = (form: Record<string, unknown>, name: string, max: number): string => {
  const value = form[name];
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
};

jobsEmailRoute.post('/jobs/email/:token', async (c) => {
  const token = c.req.param('token');
  const key = `mail:${token}`;
  const live = findLiveRun(key);
  if (live) return c.redirect(`/target/runs/${live.id}`, 303);
  const stash = getMails(token);
  if (!stash) return flashRedirect('/jobs/email', 'err', t(GONE));
  const back = `/jobs/email/${stash.id}`;
  const form = await c.req.parseBody({ all: true });
  const picked = new Set((Array.isArray(form.pick) ? form.pick : [form.pick]).filter((v): v is string => typeof v === 'string'));

  // The person's own reading of each picked candidate: their title and their company, never re-guessed.
  const now = new Date();
  const picks = stash.files.flatMap((file, f) =>
    file.candidates.flatMap((cand, i) => {
      const id = pickId(f, i);
      if (!picked.has(id)) return [];
      const title = field(form, `title.${id}`, MAX_TITLE_CHARS);
      const company = field(form, `company.${id}`, MAX_COMPANY_CHARS) || null;
      return [{ pick: { key: cand.key, url: cand.url, title, company, context: cand.context, descriptionPreview: cand.descriptionPreview }, mail: { subject: file.subject, sender: file.sender, date: file.date }, confidence: cand.confidence }];
    }),
  );
  if (picks.length === 0) return flashRedirect(back, 'err', t('mail.nothingPicked'));
  const untitled = picks.filter((p) => p.pick.title.length === 0).length;
  if (untitled > 0) return flashRedirect(back, 'err', t('mail.needsTitle', { n: untitled }));

  const source = await prisma.company.upsert({
    where: { atsType_atsToken: { atsType: AtsType.IMPORT, atsToken: MAIL_SOURCE_TOKEN } },
    update: {},
    create: { name: t('mail.sourceName'), atsType: AtsType.IMPORT, atsToken: MAIL_SOURCE_TOKEN, active: false },
    select: { id: true, name: true },
  });
  const jobs = picks.map((p) => candidateJob(p.pick, p.mail, source.id, now));
  // The person's pick, on the record: counts only, never a subject, a title or an address.
  await recordEvent({
    actor: 'user',
    action: 'mail.imported',
    entityType: 'company',
    entityId: source.id,
    details: { files: stash.files.length, picked: jobs.length, low: picks.filter((p) => p.confidence === 'low').length },
  });

  const fileLabel = t('mail.files', { n: stash.files.length });
  const { run, joined } = claimRun(key, {
    steps: ['import'],
    jobTitle: fileLabel,
    resumeName: source.name,
    heading: { running: t('import.run.running'), failed: t('import.run.failed') },
    subtitle: t('mail.run.subtitle', { n: jobs.length }),
    backUrl: back,
    backLabel: t('mail.run.back'),
  });
  if (joined) return c.redirect(`/target/runs/${run.id}`, 303);

  startRun(run.id, async () => {
    let stats: CronStats = {};
    try {
      await recordCronRun('import', async () => {
        // The person just read every one of them: nothing is sent about them, and no pack is queued.
        const out = await runImportJob(source, jobs, 'off');
        stats = out.stats;
        return out;
      });
    } catch (err) {
      logger.error({ err, runId: run.id }, 'web: mail import failed');
      return updateRun(run.id, { stage: 'error', error: t('import.failed') });
    }
    const { kind, text } = summarizeImport(stats, fileLabel, source.name);
    if (kind === 'ok') dropMails(stash.id);
    if (kind === 'err') return updateRun(run.id, { stage: 'error', error: text });
    updateRun(run.id, { stage: 'done', resultUrl: kind === 'ok' ? '/jobs' : back, flash: text, flashKind: kind });
  });
  return c.redirect(`/target/runs/${run.id}`, 303);
});
