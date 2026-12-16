/*
 * The adaptive AI engine POC as a read-only report (ADR 1060):
 *
 *   npm run adaptive:report                      # this machine
 *   npm run adaptive:report -- --profile mid     # a sample machine
 *   npm run adaptive:report -- --mode balanced --budget 5 --cloud anthropic_api:claude-haiku-4-5:billed
 *
 * Detects the hardware (or takes a sample), lists the local engines, the
 * models it would recommend, how each task would be routed under the cost
 * mode, and the upgrades it would offer. It makes no AI call, downloads
 * nothing, reads no database and changes no setting.
 */
import { AI_TASKS } from '../ai-tasks';
import { isAiProviderId } from '../ai-engine';
import type { AiBilling } from '../ai-usage';
import type { CloudEngine } from '../adaptive-ai/catalog';
import { detectHardware } from '../adaptive-ai/detect';
import { modelMemoryBudgetGb, tierOf, type HardwareProfile } from '../adaptive-ai/hardware';
import { COST_MODES, DEFAULT_POLICY, type CostMode, type CostPolicy } from '../adaptive-ai/policy';
import { SAMPLE_PROFILES } from '../adaptive-ai/sample-profiles';
import { recommendLocal, routeTask } from '../adaptive-ai/select';
import { findUpgrades } from '../adaptive-ai/updates';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function allArgs(name: string): string[] {
  return process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]!] : []));
}

function cloudEngines(): CloudEngine[] {
  return allArgs('cloud').flatMap((spec) => {
    const [provider, model, billing] = spec.split(':');
    if (!isAiProviderId(provider) || !model || !['billed', 'plan', 'local'].includes(billing ?? '')) {
      console.error(`ignored --cloud ${spec} (want provider:model:billed|plan|local)`);
      return [];
    }
    return [{ provider, model, billing: billing as AiBilling, webTools: provider === 'anthropic_api' || provider === 'claude_code' }];
  });
}

async function main(): Promise<void> {
  const sample = arg('profile');
  const profile: HardwareProfile =
    sample && sample in SAMPLE_PROFILES ? SAMPLE_PROFILES[sample as keyof typeof SAMPLE_PROFILES] : await detectHardware();
  const mode = (COST_MODES as readonly string[]).includes(arg('mode') ?? '') ? (arg('mode') as CostMode) : DEFAULT_POLICY.mode;
  const cloud = cloudEngines();
  const policy: CostPolicy = {
    mode,
    monthlyBudgetMicroUsd: Math.round(Number(arg('budget') ?? 0) * 1e6),
    spentThisMonthMicroUsd: Math.round(Number(arg('spent') ?? 0) * 1e6),
    approvedEngines: cloud.map((c) => c.provider),
  };
  const installed = profile.engines.filter((e) => e.engine === 'local_api').flatMap((e) => e.models);

  console.log(`Machine: ${profile.os}/${profile.arch} · ${profile.cpuModel} (${profile.cpuCores} cores) · ${profile.ramGb} GB RAM`);
  console.log(`GPU: ${profile.gpu.kind}${profile.gpu.name ? ` ${profile.gpu.name}` : ''}${profile.gpu.vramGb ? ` · ${profile.gpu.vramGb} GB VRAM` : ''}`);
  console.log(`Tier: ${tierOf(profile)} · a model may use ${modelMemoryBudgetGb(profile)} GB`);
  console.log(`Local engines: ${profile.engines.map((e) => `${e.name} (${e.models.join(', ') || 'no models'})`).join('; ') || 'none found'}`);
  console.log(`Cost mode: ${mode}${mode === 'balanced' ? ` · budget $${policy.monthlyBudgetMicroUsd / 1e6}/month, spent $${policy.spentThisMonthMicroUsd / 1e6}` : ''}`);

  console.log('\nRecommended local models (advice only — nothing is downloaded):');
  for (const r of recommendLocal(profile, installed)) {
    const window = r.model && r.windowTokens > 16_384 ? ` · needs a ${r.windowTokens / 1024}k context window` : '';
    const what = r.model ? `${r.model}${r.installed ? ' (installed)' : ` (download ${r.downloadGb} GB)`}${window}` : 'none strong enough on this machine';
    console.log(`  ${r.task.padEnd(12)} ${r.language}  ${what}`);
  }

  console.log('\nRouting (first = tried first; a failed quality gate falls to the next):');
  for (const task of AI_TASKS) {
    for (const language of ['en', 'he'] as const) {
      const route = routeTask({ task, language, profile, installedLocal: installed, cloud, policy });
      const plan = route.plan.map((c) => `${c.model} [${c.billing}]`).join(' → ') || 'no engine allowed';
      const out = route.excluded.map((x) => `${x.model}: ${x.reason}`).join(', ');
      console.log(`  ${task.padEnd(12)} ${language}  ${plan}${out ? `   (left out: ${out})` : ''}`);
    }
  }

  const upgrades = findUpgrades(profile, installed);
  console.log('\nUpgrades it would offer (each needs the opt-in and your approval of that model):');
  if (upgrades.length === 0) console.log('  none');
  for (const u of upgrades) console.log(`  ${u.model} (${u.downloadGb} GB) for ${u.tasks.length} task/language pairs${u.replaces ? `, over ${u.replaces}` : ''}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
