/*
 * What this computer can run (ADR 1060, the adaptive AI engine POC). Pure:
 * the facts arrive from `detect.ts` (or a test), and this file turns them
 * into a tier and a memory budget a model has to fit in. Nothing here asks
 * the system anything.
 */

export type GpuKind = 'apple' | 'nvidia' | 'amd' | 'intel' | 'none';
export type HardwareTier = 'low' | 'mid' | 'high';

export interface GpuInfo {
  kind: GpuKind;
  name: string | null;
  /** Dedicated video memory in GB; null on unified memory (Apple silicon) or when unknown. */
  vramGb: number | null;
}

export interface LocalEngineInfo {
  name: 'Ollama' | 'LM Studio';
  engine: 'local_api' | 'openai_api';
  base: string;
  models: string[];
}

export interface HardwareProfile {
  os: 'darwin' | 'linux' | 'win32' | 'other';
  arch: string;
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  freeRamGb: number;
  gpu: GpuInfo;
  /** Local model servers answering on this machine, with the models they have pulled. */
  engines: LocalEngineInfo[];
}

/** Of unified memory, what a model may take and leave the OS, the browser and Renaski room. */
const UNIFIED_SHARE = 0.65;
/** Running on the CPU alone: a model larger than this share of RAM swaps. */
const CPU_ONLY_SHARE = 0.6;
/** GB the operating system keeps whatever the share says. */
const OS_RESERVE_GB = 3;
/** Budget thresholds (GB a model may occupy) between the tiers. */
const TIER_MID_GB = 7;
const TIER_HIGH_GB = 18;

/**
 * The memory a model may occupy here, in GB. Apple silicon shares RAM with
 * its GPU; a discrete GPU with known VRAM runs what fits in it; anything
 * else runs on the CPU from system RAM, more slowly and less of it.
 */
export function modelMemoryBudgetGb(p: HardwareProfile): number {
  if (p.gpu.kind === 'apple') return round1(Math.max(0, Math.min(p.ramGb * UNIFIED_SHARE, p.ramGb - OS_RESERVE_GB)));
  if (p.gpu.vramGb !== null && p.gpu.vramGb > 0 && (p.gpu.kind === 'nvidia' || p.gpu.kind === 'amd')) return round1(p.gpu.vramGb * 0.9);
  return round1(Math.max(0, Math.min(p.ramGb * CPU_ONLY_SHARE, p.ramGb - OS_RESERVE_GB)));
}

/** Whether a local model runs on an accelerator here, which decides the speed estimate. */
export function accelerated(p: HardwareProfile): boolean {
  return p.gpu.kind === 'apple' || ((p.gpu.kind === 'nvidia' || p.gpu.kind === 'amd') && (p.gpu.vramGb ?? 0) >= 4);
}

export function tierOf(p: HardwareProfile): HardwareTier {
  const budget = modelMemoryBudgetGb(p);
  if (budget >= TIER_HIGH_GB && accelerated(p)) return 'high';
  if (budget >= TIER_MID_GB) return 'mid';
  return 'low';
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`
 * → the largest card. Null when the output names no card.
 */
export function parseNvidiaSmi(out: string): GpuInfo | null {
  let best: GpuInfo | null = null;
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(.+?)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(line);
    if (!m) continue;
    const vramGb = round1(Number(m[2]) / 1024);
    if (!best || vramGb > (best.vramGb ?? 0)) best = { kind: 'nvidia', name: m[1]!, vramGb };
  }
  return best;
}

/** `sysctl -n machdep.cpu.brand_string` on a Mac: "Apple M2 Pro" means unified memory. */
export function appleSiliconFrom(cpuBrand: string): GpuInfo | null {
  const m = /\bApple (M\d+(?: (?:Pro|Max|Ultra))?)\b/.exec(cpuBrand);
  return m ? { kind: 'apple', name: m[1]!, vramGb: null } : null;
}

export function osOf(platform: string): HardwareProfile['os'] {
  return platform === 'darwin' || platform === 'linux' || platform === 'win32' ? platform : 'other';
}
