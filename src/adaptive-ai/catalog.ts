import type { AiProviderId } from '../ai-engine';
import type { AiBilling } from '../ai-usage';
import { priceOf } from '../ai-prices';
import { accelerated, type HardwareProfile } from './hardware';

/*
 * The models the adaptive engine can choose between (ADR 1060). Pure.
 *
 * Local models are a curated list of Ollama tags with what they need to run
 * and a SEED estimate of how well they do our work (1–5 per axis). The seed
 * is a starting point, not a measurement: `benchmark.ts` runs the same
 * Hebrew and English tasks the gates hold real calls to, and a benchmark
 * result replaces the seed for a model that was measured here. Sizes are
 * the default (Q4) download; `memoryGb` adds the KV cache of a 16k window.
 *
 * Cloud models are never listed here: they are the engines the person has
 * already set up and enabled (ai-engine.ts), passed in as `CloudEngine`.
 */

export interface QualityAxes {
  /** English prose and instruction following. */
  en: number;
  /** Hebrew prose: grammar, register, right-to-left punctuation. */
  he: number;
  /** A reply that parses as the JSON asked for. */
  json: number;
  /** Multi-step reading: a posting against a resume, a story against evidence. */
  reasoning: number;
}

export interface LocalModel {
  /** The Ollama tag, exactly as `ollama pull` takes it. */
  model: string;
  paramsB: number;
  downloadGb: number;
  memoryGb: number;
  contextK: number;
  quality: QualityAxes;
}

export const LOCAL_CATALOG: readonly LocalModel[] = [
  { model: 'qwen3:4b', paramsB: 4, downloadGb: 2.5, memoryGb: 4.5, contextK: 40, quality: { en: 3, he: 2, json: 4, reasoning: 3 } },
  { model: 'gemma3:4b', paramsB: 4, downloadGb: 3.4, memoryGb: 5, contextK: 128, quality: { en: 3, he: 3, json: 3, reasoning: 2 } },
  { model: 'llama3.1:8b', paramsB: 8, downloadGb: 4.9, memoryGb: 7, contextK: 128, quality: { en: 4, he: 2, json: 3, reasoning: 3 } },
  { model: 'qwen3:8b', paramsB: 8, downloadGb: 5.2, memoryGb: 7, contextK: 40, quality: { en: 4, he: 3, json: 4, reasoning: 4 } },
  { model: 'aya-expanse:8b', paramsB: 8, downloadGb: 5.1, memoryGb: 7, contextK: 8, quality: { en: 3, he: 4, json: 3, reasoning: 3 } },
  { model: 'gemma3:12b', paramsB: 12, downloadGb: 8.1, memoryGb: 11, contextK: 128, quality: { en: 4, he: 4, json: 4, reasoning: 4 } },
  { model: 'qwen3:14b', paramsB: 14, downloadGb: 9.3, memoryGb: 12, contextK: 40, quality: { en: 4, he: 3, json: 5, reasoning: 4 } },
  { model: 'gemma3:27b', paramsB: 27, downloadGb: 17, memoryGb: 21, contextK: 128, quality: { en: 5, he: 4, json: 4, reasoning: 5 } },
  { model: 'qwen3:32b', paramsB: 32, downloadGb: 20, memoryGb: 24, contextK: 40, quality: { en: 5, he: 4, json: 5, reasoning: 5 } },
  { model: 'aya-expanse:32b', paramsB: 32, downloadGb: 20, memoryGb: 24, contextK: 8, quality: { en: 4, he: 5, json: 3, reasoning: 4 } },
];

/** A model pulled here that the catalog does not know: assumed weak until a benchmark says otherwise. */
const UNKNOWN_QUALITY: QualityAxes = { en: 2, he: 1, json: 2, reasoning: 2 };
const UNKNOWN_CONTEXT_K = 8;

export function catalogEntry(model: string): LocalModel | null {
  const tag = model.includes(':') ? model : `${model}:latest`;
  return LOCAL_CATALOG.find((m) => m.model === tag || m.model === model) ?? null;
}

/** An engine the person already enabled, as the adaptive engine may consider it. */
export interface CloudEngine {
  provider: AiProviderId;
  model: string;
  billing: AiBilling;
  webTools: boolean;
}

/** One model on one engine, the unit the router orders. */
export interface Candidate {
  provider: AiProviderId;
  model: string;
  billing: AiBilling;
  /** True when no text leaves this machine. */
  local: boolean;
  /** Pulled already (local), or enabled already (cloud). */
  ready: boolean;
  memoryGb: number;
  contextK: number;
  quality: QualityAxes;
  /** Estimated output tokens a second. */
  tokensPerSec: number;
  webTools: boolean;
  /** Where the quality came from: the seed table, a benchmark run here, or a default for an unknown model. */
  qualitySource: 'seed' | 'benchmark' | 'unknown' | 'vendor';
}

/** Frontier cloud models are assumed strong on every axis; their cost and data leaving the machine are what limit them. */
const CLOUD_QUALITY: QualityAxes = { en: 5, he: 5, json: 5, reasoning: 5 };
const CLOUD_TOKENS_PER_SEC = 60;

/**
 * Memory bandwidth in GB/s, which bounds a local model's speed: every token
 * reads the whole model once. Rough by class, stated as an estimate.
 */
function bandwidthGbps(p: HardwareProfile): number {
  if (p.gpu.kind === 'apple') {
    const chip = p.gpu.name ?? '';
    if (/Ultra/.test(chip)) return 800;
    if (/Max/.test(chip)) return 400;
    if (/Pro/.test(chip)) return 200;
    return 100;
  }
  if (accelerated(p)) return p.gpu.kind === 'nvidia' ? 450 : 350;
  return 40;
}

export function localCandidate(model: string, p: HardwareProfile, ready: boolean, measured?: QualityAxes): Candidate {
  const entry = catalogEntry(model);
  const memoryGb = entry?.memoryGb ?? 8;
  return {
    provider: 'local_api',
    model: entry?.model ?? model,
    billing: 'local',
    local: true,
    ready,
    memoryGb,
    contextK: entry?.contextK ?? UNKNOWN_CONTEXT_K,
    quality: measured ?? entry?.quality ?? UNKNOWN_QUALITY,
    // Half the theoretical bound: compute, sampling and the prompt take the rest.
    tokensPerSec: Math.round((bandwidthGbps(p) / memoryGb) * 0.5),
    webTools: false,
    qualitySource: measured ? 'benchmark' : entry ? 'seed' : 'unknown',
  };
}

export function cloudCandidate(e: CloudEngine): Candidate {
  return {
    provider: e.provider,
    model: e.model,
    billing: e.billing,
    local: e.billing === 'local',
    ready: true,
    memoryGb: 0,
    contextK: 200,
    quality: CLOUD_QUALITY,
    tokensPerSec: CLOUD_TOKENS_PER_SEC,
    webTools: e.webTools,
    qualitySource: 'vendor',
  };
}

/**
 * What one call of this size is expected to cost, in micro-dollars: 0 for a
 * local or plan-covered engine, the price table for a billed one, null when
 * the table does not know the model — which the cost policy reads as "not
 * allowed", never as free.
 */
export function estimateCallMicroUsd(c: Candidate, inputTokens: number, outputTokens: number): number | null {
  if (c.billing !== 'billed') return 0;
  const price = priceOf(c.model);
  if (!price) return null;
  return Math.round(inputTokens * price.input + outputTokens * price.output);
}
