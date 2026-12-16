/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { recordEvent } from '../../audit/store';
import { fetchPercentiles } from '../../levels/client';
import { forgetLevelsApiKey, levelsConnectionStatus, saveLevelsApiKey } from '../../levels/connection';
import { LevelsError, queryFromForm, type LevelsFailure } from '../../levels/model';
import { clearLevelsResult, levelsResult, setLevelsResult } from '../../levels/session';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { LevelsPage } from '../pages/levels';

/*
 * The Levels.fyi page (ADR 1053). Saving a key, removing it and pulling data
 * are each one explicit POST; a GET never calls Levels.fyi.
 */

export const levelsRoute = new Hono();

const PAGE = '/settings/levels';

const FAILURE: Record<LevelsFailure, MessageKey> = {
  'no-key': 'levels.failure.noKey',
  unauthorized: 'levels.failure.unauthorized',
  forbidden: 'levels.failure.forbidden',
  'rate-limited': 'levels.failure.rateLimited',
  'bad-reply': 'levels.failure.badReply',
  unreachable: 'levels.failure.unreachable',
};

levelsRoute.get(PAGE, async (c) => {
  const connection = await levelsConnectionStatus();
  return c.html(
    <LevelsPage connection={connection} result={levelsResult()} flash={parseFlashCookie(c.req.header('cookie'))} />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

levelsRoute.post(`${PAGE}/key`, async (c) => {
  const body = await c.req.parseBody();
  const key = typeof body.apiKey === 'string' ? body.apiKey : '';
  const saved = await saveLevelsApiKey(key);
  return saved ? flashRedirect(PAGE, 'ok', t('levels.keySavedFlash')) : flashRedirect(PAGE, 'err', t('levels.keyRefused'));
});

levelsRoute.post(`${PAGE}/forget`, async () => {
  await forgetLevelsApiKey();
  clearLevelsResult();
  return flashRedirect(PAGE, 'ok', t('levels.keyRemovedFlash'));
});

levelsRoute.post(`${PAGE}/pull`, async (c) => {
  const query = queryFromForm(await c.req.parseBody());
  if (!query) return flashRedirect(PAGE, 'err', t('levels.queryRefused'));
  try {
    const rows = await fetchPercentiles(query);
    setLevelsResult({ query, rows, readAt: new Date() });
    await recordEvent({ actor: 'user', action: 'levels.read', entityType: 'levels-benchmark', entityId: query.jobFamilySlug, details: { outcome: 'ok', rows: rows.length } });
    return flashRedirect(PAGE, 'ok', t('levels.pulledFlash'));
  } catch (error) {
    const reason: LevelsFailure = error instanceof LevelsError ? error.reason : 'unreachable';
    await recordEvent({ actor: 'user', action: 'levels.read', entityType: 'levels-benchmark', entityId: query.jobFamilySlug, details: { outcome: reason } });
    return flashRedirect(PAGE, 'err', t(FAILURE[reason]));
  }
});
