import { Hono } from 'hono';
import { logger } from '../../logger';
import { listOllamaModels } from '../../server-models';
import { modelAnswers, pullModel } from '../../local-ai/pull';
import { cancelRun, clearRun, currentRun, startRun, type RunIo } from '../../local-ai/runs';
import { isSetupModel, usableListed } from '../../local-ai/setup';
import { enableLocalModel, loadLocalSetup, localRoot } from '../../local-ai/store';
import { t } from '../../i18n/t';
import { flashRedirect } from '../flash';
import { runState } from '../local-ai-words';

/*
 * The guided local set-up's actions (ADR 1072). Every one that changes
 * anything is a POST the person pressed: a GET only reads the run's state.
 * The model pulled is the one the card offered, from a fixed list, never a
 * name typed into a form; and only on an install where the card is shown.
 */

export const localAiRoute = new Hono();

const CARD = '/settings?tab=ai#local-ai';

function runIo(root: string, pull: boolean): RunIo {
  return {
    pull: pull ? (model, signal, onEvent) => pullModel(root, model, signal, onEvent) : async () => {},
    verify: (model, signal) => modelAnswers(root, model, signal),
    enable: enableLocalModel,
    // The model, the phase and the kind of failure only: never Ollama's message, never anything of the person's.
    log: (fields) => logger.info(fields, 'local-ai: setup'),
  };
}

localAiRoute.get('/settings/ai/local-setup/state', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(runState(currentRun()));
});

/** Download the offered model, then check it loads, then put it to work. */
localAiRoute.post('/settings/ai/local-setup/start', async (c) => {
  const form = await c.req.parseBody();
  const view = await loadLocalSetup();
  if (!view) return flashRedirect(CARD, 'err', t('localAi.flash.notHere'));
  if (!isSetupModel(form.model) || form.model !== view.preflight.model) return flashRedirect(CARD, 'err', t('localAi.flash.unknownModel'));
  if (view.state === 'absent' || view.state === 'stopped') return flashRedirect(CARD, 'err', t('localAi.fail.unavailable'));
  if (view.preflight.blockers.length > 0) {
    return flashRedirect(CARD, 'err', t(view.preflight.blockers.includes('disk') ? 'localAi.fail.disk' : 'localAi.flash.platform'));
  }
  if (!startRun(form.model, runIo(await localRoot(), true))) return flashRedirect(CARD, 'err', t('localAi.flash.running'));
  return c.redirect(CARD, 303);
});

/** A model already on this computer: no download, the same check, then the same switch-on. */
localAiRoute.post('/settings/ai/local-setup/use', async (c) => {
  const form = await c.req.parseBody();
  const view = await loadLocalSetup();
  if (!view) return flashRedirect(CARD, 'err', t('localAi.flash.notHere'));
  const root = await localRoot();
  const listed = await listOllamaModels(root);
  // Any pulled model the catalog knows: the card's pick may have changed since the page was drawn (a pull ended).
  if (!('models' in listed) || !usableListed(listed.models, form.model)) return flashRedirect(CARD, 'err', t('localAi.flash.unknownModel'));
  if (!startRun(form.model, runIo(root, false))) return flashRedirect(CARD, 'err', t('localAi.flash.running'));
  return c.redirect(CARD, 303);
});

localAiRoute.post('/settings/ai/local-setup/cancel', (c) => {
  cancelRun();
  return c.redirect(CARD, 303);
});

/** "Try again" and "Close" after a run ended: the card reads Ollama afresh. */
localAiRoute.post('/settings/ai/local-setup/dismiss', (c) => {
  clearRun();
  return c.redirect(CARD, 303);
});
