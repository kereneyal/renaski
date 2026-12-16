import { execFile } from 'node:child_process';
import os from 'node:os';
import { findLocalServers } from '../server-models';
import { appleSiliconFrom, osOf, parseNvidiaSmi, type GpuInfo, type HardwareProfile } from './hardware';

/*
 * The one file of the adaptive engine that asks the system anything
 * (ADR 1060). Read-only: `os` for CPU and memory, `sysctl` on a Mac and
 * `nvidia-smi` where it exists for the GPU (each with a short timeout and
 * no shell), and `server-models.ts:findLocalServers` for Ollama / LM Studio
 * on their default local ports. Nothing is installed, written or sent off
 * this machine.
 */

const PROBE_TIMEOUT_MS = 2_000;
const GB = 1024 ** 3;

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

async function detectGpu(platform: string, cpuModel: string): Promise<GpuInfo> {
  if (platform === 'darwin') {
    const brand = (await run('sysctl', ['-n', 'machdep.cpu.brand_string'])) ?? cpuModel;
    const apple = appleSiliconFrom(brand);
    if (apple) return apple;
  }
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  return (smi ? parseNvidiaSmi(smi) : null) ?? { kind: 'none', name: null, vramGb: null };
}

export async function detectHardware(): Promise<HardwareProfile> {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model ?? 'unknown';
  const [gpu, servers] = await Promise.all([detectGpu(process.platform, cpuModel), findLocalServers()]);
  return {
    os: osOf(process.platform),
    arch: process.arch,
    cpuModel,
    cpuCores: cpus.length,
    ramGb: Math.round((os.totalmem() / GB) * 10) / 10,
    freeRamGb: Math.round((os.freemem() / GB) * 10) / 10,
    gpu,
    engines: servers.map((s) => ({ name: s.name as 'Ollama' | 'LM Studio', engine: s.engine, base: s.base, models: s.models })),
  };
}
