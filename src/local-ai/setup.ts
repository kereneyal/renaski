import { catalogEntry, LOCAL_CATALOG } from '../adaptive-ai/catalog';
import { listsModel } from '../server-models';

/*
 * The guided set-up of a free, private model on this computer (ADR 1072).
 * Pure: what the card says, which model it offers, whether this machine has
 * the room for it, and how Ollama's pull stream reads as progress. The I/O
 * (Ollama's own API over loopback, the disk and the memory) is `pull.ts` and
 * `system.ts`; the one run in flight is `runs.ts`.
 *
 * Nothing here installs anything. Ollama itself is installed by the person,
 * from its official page in their own browser; a model is downloaded only
 * after they confirm the size on the card.
 */

const GB = 1e9;

/** The model offered by default, and the one offered on a machine with room for more. */
export const DEFAULT_SETUP_MODEL = 'qwen3:4b';
export const ROOMY_SETUP_MODEL = 'qwen3:8b';
/** At or above this much memory the larger model is offered, with a wider window. */
const ROOMY_RAM_GB = 16;
/** Under this much memory the card says a local model may be slow here (a warning, never a block). */
const SLOW_RAM_GB = 12;
/** Free disk asked for beyond the download itself: Ollama unpacks and verifies beside it. */
const DISK_HEADROOM_GB = 2;
/** The context window set with the model: a comparison needs about 22k tokens, so 32k where memory allows. */
const ROOMY_CONTEXT_TOKENS = 32_768;
const SMALL_CONTEXT_TOKENS = 16_384;

/** The models the card may offer for download — a fixed list: a name from a form is never pulled. */
const SETUP_MODELS = [DEFAULT_SETUP_MODEL, ROOMY_SETUP_MODEL] as const;
export type SetupModel = (typeof SETUP_MODELS)[number];

export function isSetupModel(value: unknown): value is SetupModel {
  return typeof value === 'string' && (SETUP_MODELS as readonly string[]).includes(value);
}

/** The model for a machine with this much memory (null = unknown: the default). */
export function pickSetupModel(ramGb: number | null): SetupModel {
  return ramGb !== null && ramGb >= ROOMY_RAM_GB ? ROOMY_SETUP_MODEL : DEFAULT_SETUP_MODEL;
}

/** The context window stored with the model. */
export function contextFor(ramGb: number | null): number {
  return ramGb !== null && ramGb >= ROOMY_RAM_GB ? ROOMY_CONTEXT_TOKENS : SMALL_CONTEXT_TOKENS;
}

/** The download in bytes, from the catalog's measured size. */
export function downloadBytes(model: SetupModel): number {
  const entry = catalogEntry(model);
  if (!entry) throw new Error(`setup model ${model} is not in the catalog`);
  return Math.round(entry.downloadGb * GB);
}

export function diskNeededBytes(model: SetupModel): number {
  return downloadBytes(model) + DISK_HEADROOM_GB * GB;
}

/** A pulled model the catalog knows, so it can be used as it is: `prefer` when pulled, else the catalog's first, else null. */
export function suitableModel(models: readonly string[], prefer?: string): string | null {
  const named = (model: string): string => (models.includes(model) ? model : `${model}:latest`);
  if (prefer && listsModel(models, prefer)) return named(prefer);
  for (const entry of LOCAL_CATALOG) if (listsModel(models, entry.model)) return named(entry.model);
  return null;
}

/** Whether `model` is one Ollama listed and the catalog knows — what "use the model already here" may switch on. */
export function usableListed(models: readonly string[], model: unknown): model is string {
  return typeof model === 'string' && models.includes(model) && catalogEntry(model) !== null;
}

export interface MachineFacts {
  platform: string;
  arch: string;
  ramGb: number | null;
  /** Free bytes where Ollama keeps its models (null = could not be read). */
  freeDiskBytes: number | null;
}

/** Where Ollama runs: 64-bit Windows, macOS and Linux. */
const SUPPORTED_PLATFORMS = ['win32', 'darwin', 'linux'] as const;
const SUPPORTED_ARCHES = ['x64', 'arm64'] as const;

export type Blocker = 'platform' | 'disk';
export type Warning = 'slow' | 'diskUnknown' | 'smallWindow';

export interface Preflight {
  model: SetupModel;
  downloadBytes: number;
  neededBytes: number;
  blockers: Blocker[];
  warnings: Warning[];
}

/** What the card says before a download: the size, and what of this machine stands in the way or slows it. */
export function preflight(facts: MachineFacts): Preflight {
  const model = pickSetupModel(facts.ramGb);
  const neededBytes = diskNeededBytes(model);
  const blockers: Blocker[] = [];
  const warnings: Warning[] = [];
  if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(facts.platform) || !(SUPPORTED_ARCHES as readonly string[]).includes(facts.arch)) {
    blockers.push('platform');
  }
  if (facts.freeDiskBytes === null) warnings.push('diskUnknown');
  else if (facts.freeDiskBytes < neededBytes) blockers.push('disk');
  if (facts.ramGb !== null && facts.ramGb < SLOW_RAM_GB) warnings.push('slow');
  if (contextFor(facts.ramGb) < ROOMY_CONTEXT_TOKENS) warnings.push('smallWindow');
  return { model, downloadBytes: downloadBytes(model), neededBytes, blockers, warnings };
}

/** Gigabytes with one decimal, for a sentence ("2.5"). */
export function gigabytes(bytes: number): string {
  return (Math.round((bytes / GB) * 10) / 10).toFixed(1);
}

/** The official download page for this system — opened in the person's own browser, never fetched here. */
export function downloadPage(platform: string): string {
  if (platform === 'win32') return 'https://ollama.com/download/windows';
  if (platform === 'darwin') return 'https://ollama.com/download/mac';
  if (platform === 'linux') return 'https://ollama.com/download/linux';
  return 'https://ollama.com/download';
}

/** Where an installed Ollama's program sits, per system — looked for (exists or not), never run. */
export function installPaths(platform: string, env: { LOCALAPPDATA?: string; HOME?: string }): string[] {
  if (platform === 'win32') return env.LOCALAPPDATA ? [`${env.LOCALAPPDATA}\\Programs\\Ollama\\ollama.exe`] : [];
  if (platform === 'darwin') return ['/Applications/Ollama.app', ...(env.HOME ? [`${env.HOME}/Applications/Ollama.app`] : [])];
  if (platform === 'linux') return ['/usr/local/bin/ollama', '/usr/bin/ollama'];
  return [];
}

/** The card's state when nothing is running: what Ollama answered, and what is stored for the local engine. */
export type SetupState = 'absent' | 'stopped' | 'noModel' | 'hasModel' | 'ready';

export interface SetupInput {
  /** The models Ollama listed, or null when it did not answer. */
  models: string[] | null;
  /** Whether Ollama's program was found on this computer. */
  installed: boolean;
  /** The model the local engine is set to use, when it stands in the engine list. */
  engineModel: string | null;
}

export function setupState(input: SetupInput): SetupState {
  if (input.models === null) return input.installed ? 'stopped' : 'absent';
  if (input.engineModel && listsModel(input.models, input.engineModel)) return 'ready';
  return suitableModel(input.models) ? 'hasModel' : 'noModel';
}

/* ---- Ollama's pull stream (POST /api/pull, one JSON object a line) ---- */

export interface PullEvent {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
  error?: string;
}

/** One line of the stream, or null for a line that is not one of its objects. */
export function parsePullLine(line: string): PullEvent | null {
  const text = line.trim();
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.error === 'string') return { status: 'error', error: o.error };
  if (typeof o.status !== 'string') return null;
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  return {
    status: o.status,
    ...(typeof o.digest === 'string' && { digest: o.digest }),
    ...(num(o.total) !== undefined && { total: num(o.total) }),
    ...(num(o.completed) !== undefined && { completed: num(o.completed) }),
  };
}

/** The download in steps a person reads; the digests and hashes stay out of sight. */
export type PullStep = 'preparing' | 'downloading' | 'verifying' | 'finishing' | 'done';

export function stepOf(status: string): PullStep {
  if (status === 'success') return 'done';
  if (status.startsWith('pulling manifest')) return 'preparing';
  if (status.startsWith('pulling')) return 'downloading';
  if (status.startsWith('verifying')) return 'verifying';
  return 'finishing';
}

/** Bytes across every layer the stream has named: Ollama reports each layer on its own. */
export interface PullProgress {
  step: PullStep;
  completed: number;
  total: number;
  layers: Record<string, { completed: number; total: number }>;
}

export const NO_PROGRESS: PullProgress = { step: 'preparing', completed: 0, total: 0, layers: {} };

export function addPullEvent(p: PullProgress, e: PullEvent): PullProgress {
  const layers = { ...p.layers };
  if (e.digest && e.total !== undefined) {
    const before = layers[e.digest];
    layers[e.digest] = { total: e.total, completed: Math.max(before?.completed ?? 0, Math.min(e.completed ?? 0, e.total)) };
  }
  const all = Object.values(layers);
  return {
    step: stepOf(e.status),
    completed: all.reduce((s, l) => s + l.completed, 0),
    total: all.reduce((s, l) => s + l.total, 0),
    layers,
  };
}

/** Whole percent, 0–100; null while the size is not known yet. */
export function percentOf(p: PullProgress): number | null {
  if (p.step === 'done') return 100;
  if (p.total <= 0) return null;
  return Math.min(100, Math.floor((p.completed / p.total) * 100));
}

/** Why a set-up failed, as a kind the card words — the raw message is never shown or logged. */
export type FailureKind = 'disk' | 'network' | 'unavailable' | 'notFound' | 'notLoaded' | 'other';

export function failureKind(message: string): FailureKind {
  const m = message.toLowerCase();
  if (/no space|not enough space|disk full|enospc|insufficient (disk|storage)/.test(m)) return 'disk';
  if (/file does not exist|manifest unknown|not found/.test(m)) return 'notFound';
  if (/econnrefused|connection refused|ollama is not running/.test(m)) return 'unavailable';
  if (/timeout|timed out|dial tcp|tls|eof|network|econnreset|enotfound|fetch failed|i\/o/.test(m)) return 'network';
  return 'other';
}
