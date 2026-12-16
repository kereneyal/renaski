import type { HardwareProfile } from './hardware';

/*
 * Three machines the adaptive engine is tested and demonstrated against
 * (ADR 1060): `npm run adaptive:report -- --profile low|mid|high` and the
 * tests read the same rows. Invented, typical of each class.
 */

export const SAMPLE_PROFILES: Record<'low' | 'mid' | 'high', HardwareProfile> = {
  low: {
    os: 'win32',
    arch: 'x64',
    cpuModel: 'Intel Core i5-8250U',
    cpuCores: 8,
    ramGb: 8,
    freeRamGb: 3,
    gpu: { kind: 'intel', name: 'UHD 620', vramGb: null },
    engines: [{ name: 'Ollama', engine: 'local_api', base: 'http://127.0.0.1:11434', models: ['qwen3:4b'] }],
  },
  mid: {
    os: 'darwin',
    arch: 'arm64',
    cpuModel: 'Apple M2',
    cpuCores: 8,
    ramGb: 16,
    freeRamGb: 9,
    gpu: { kind: 'apple', name: 'M2', vramGb: null },
    engines: [{ name: 'Ollama', engine: 'local_api', base: 'http://127.0.0.1:11434', models: ['qwen3:8b'] }],
  },
  high: {
    os: 'linux',
    arch: 'x64',
    cpuModel: 'AMD Ryzen 9 7950X',
    cpuCores: 32,
    ramGb: 64,
    freeRamGb: 48,
    gpu: { kind: 'nvidia', name: 'NVIDIA GeForce RTX 4090', vramGb: 24 },
    engines: [{ name: 'Ollama', engine: 'local_api', base: 'http://127.0.0.1:11434', models: ['qwen3:8b', 'gemma3:27b'] }],
  },
};
