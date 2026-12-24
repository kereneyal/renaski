import { aiEngineOrder, parseAiEngineConfig, resolveAiEngine, withEngineFirst } from '../ai-engine';
import { forgetAiProbe, getAiEngineEnv, localAiBase } from '../ai-runtime';
import { localInstall } from '../local/install';
import { localServerDiscoveryOn, listOllamaModels, LOCAL_LIST_TIMEOUT_MS } from '../server-models';
import { getAiKeys, getSettings, setAiEngineConfig, setLocalContextTokens } from '../settings';
import { machineFacts, ollamaInstalled } from './pull';
import { contextFor, downloadPage, pickSetupModel, preflight, setupState, suitableModel, type Preflight, type SetupState } from './setup';
import { currentRun, type RunView } from './runs';

/*
 * What the guided local set-up reads and writes (ADR 1072): Ollama's model
 * list at the local engine's address, this machine's facts, and — after a
 * model answered — the local engine's place in the list, as the wizard's
 * "Use it" stores it (`withEngineFirst`). Nothing else is written.
 */

export interface LocalSetupView {
  state: SetupState;
  /** A pulled model the engine can use as it is (state hasModel). */
  existing: string | null;
  preflight: Preflight;
  /** This machine's memory and free disk, as the card states them (null = could not be read). */
  ramGb: number | null;
  freeDiskBytes: number | null;
  downloadPage: string;
  run: RunView | null;
}

/** The card's view; null where it has no place (a server install, or the Tutorial Studio's isolation). */
export async function loadLocalSetup(): Promise<LocalSetupView | null> {
  if (!localInstall() || !localServerDiscoveryOn()) return null;
  const [settings, keys, facts] = await Promise.all([getSettings(), getAiKeys(), machineFacts()]);
  const env = getAiEngineEnv(keys, settings.openAiBaseUrl);
  const config = parseAiEngineConfig(settings.aiEngine);
  const listed = await listOllamaModels(localAiBase(settings.localAiUrl), LOCAL_LIST_TIMEOUT_MS);
  const models = 'models' in listed ? listed.models : null;
  const inList = aiEngineOrder(config, env.provider).includes('local_api');
  const engineModel = inList ? resolveAiEngine(settings.aiEngine, env).modelFor('local_api', 'classifier') || null : null;
  const state = setupState({ models, installed: models === null && ollamaInstalled(), engineModel });
  return {
    state,
    existing: models ? suitableModel(models, pickSetupModel(facts.ramGb)) : null,
    preflight: preflight(facts),
    ramGb: facts.ramGb,
    freeDiskBytes: facts.freeDiskBytes,
    downloadPage: downloadPage(facts.platform),
    run: currentRun(),
  };
}

/** The local engine's Ollama root, as calls use it. */
export async function localRoot(): Promise<string> {
  return localAiBase((await getSettings()).localAiUrl);
}

/** Puts a model that answered to work: the local engine first, this model in every slot, a window for this machine when none is set. */
export async function enableLocalModel(model: string): Promise<void> {
  const [settings, keys, facts] = await Promise.all([getSettings(), getAiKeys(), machineFacts()]);
  const env = getAiEngineEnv(keys, settings.openAiBaseUrl);
  // A window the person chose on the engine's card is theirs; only an unset one is filled in.
  if (settings.localContextTokens === null) await setLocalContextTokens(contextFor(facts.ramGb));
  await setAiEngineConfig(withEngineFirst(parseAiEngineConfig(settings.aiEngine), 'local_api', env, model));
  forgetAiProbe();
}
