/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import { CSV_FILE_SEPARATOR, extractLinkedInPdfText } from '../../linkedin/model';
import {
  createLinkedInScan,
  deleteLinkedInScan,
  deltaForScan,
  draftScanHeadlineAndAbout,
  getLinkedInScan,
  listLinkedInScans,
} from '../../linkedin/store';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { LinkedInPage } from '../pages/linkedin';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 120_000;

export const linkedinRoutes = new Hono();

const flashOf = (c: { req: { header: (n: string) => string | undefined } }) =>
  parseFlashCookie(c.req.header('cookie'));

linkedinRoutes.get('/linkedin', async (c) => {
  const flash = flashOf(c);
  if (flash) c.header('Set-Cookie', clearFlashCookie());
  const scanParam = Number(c.req.query('scan') ?? '');
  const history = await listLinkedInScans(50);

  let selected =
    Number.isInteger(scanParam) && scanParam > 0
      ? (history.find((h) => h.id === scanParam) ?? (await getLinkedInScan(scanParam)))
      : (history[0] ?? null);
  if (!selected && history.length > 0) {
    selected = history[0]!;
  }

  const delta = deltaForScan(selected, history);

  return c.html(
    <LinkedInPage
      selected={selected}
      history={history}
      delta={delta}
      flash={flash}
    />,
  );
});

linkedinRoutes.post('/linkedin/scan', async (c) => {
  const body = await c.req.parseBody({ all: true });
  const rawUploaded = body.file;
  const uploadedList = (Array.isArray(rawUploaded) ? rawUploaded : [rawUploaded]).filter(
    (item): item is File =>
      Boolean(item && typeof item === 'object' && 'arrayBuffer' in item && item.size > 0),
  );
  const rawPasted = Array.isArray(body.rawText) ? body.rawText[0] : body.rawText;
  const pasted = typeof rawPasted === 'string' ? rawPasted.trim() : '';

  let rawText = '';
  let filename: string | null = null;
  let fileBytes: Buffer | undefined;

  if (uploadedList.length > 0) {
    const totalBytes = uploadedList.reduce((acc, f) => acc + f.size, 0);
    if (totalBytes > MAX_UPLOAD_BYTES) {
      return flashRedirect('/linkedin', 'err', t('linkedin.upload.emptyError'));
    }

    const filenames: string[] = [];
    const textChunks: string[] = [];
    const byteChunks: Buffer[] = [];

    try {
      for (const uploaded of uploadedList) {
        const name = uploaded.name || 'Profile.csv';
        filenames.push(name);
        const buf = Buffer.from(await uploaded.arrayBuffer());
        byteChunks.push(buf);
        const isPdf =
          name.toLowerCase().endsWith('.pdf') ||
          uploaded.type === 'application/pdf' ||
          buf.subarray(0, 5).toString('ascii') === '%PDF-';
        const chunkText = isPdf ? await extractLinkedInPdfText(buf) : buf.toString('utf8');
        if (chunkText.trim()) {
          textChunks.push(chunkText);
        }
      }
    } catch (err) {
      return flashRedirect(
        '/linkedin',
        'err',
        err instanceof Error ? err.message : t('linkedin.upload.emptyError'),
      );
    }

    filename = filenames.join(', ');
    fileBytes = Buffer.concat(byteChunks);
    rawText = textChunks.join(CSV_FILE_SEPARATOR);
  } else if (pasted.length > 0) {
    rawText = pasted.slice(0, MAX_TEXT_CHARS);
  }

  if (!rawText.trim()) {
    return flashRedirect('/linkedin', 'err', t('linkedin.upload.emptyError'));
  }

  const scan = await createLinkedInScan({
    rawText: rawText.slice(0, MAX_TEXT_CHARS),
    filename,
    fileBytes,
  });

  return flashRedirect(
    `/linkedin?scan=${scan.id}`,
    'ok',
    t('linkedin.upload.scanned', {
      version: formatNumber(scan.version),
      score: formatNumber(scan.totalScore),
      issues: formatNumber(scan.issuesCount),
    }),
  );
});

linkedinRoutes.post('/linkedin/:id/draft', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.redirect('/linkedin', 303);

  const updated = await draftScanHeadlineAndAbout(id);
  if (updated) {
    return flashRedirect(`/linkedin?scan=${id}`, 'ok', t('linkedin.draft.generated'));
  }
  return c.redirect(`/linkedin?scan=${id}`, 303);
});

linkedinRoutes.post('/linkedin/:id/delete', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isInteger(id) && id > 0) {
    const ok = await deleteLinkedInScan(id);
    if (ok) {
      return flashRedirect('/linkedin', 'ok', t('linkedin.history.deleted'));
    }
  }
  return c.redirect('/linkedin', 303);
});
