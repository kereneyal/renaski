// ARCH-3 of the install QA (`install-qa.mjs`): did the x64 package run on a real Intel Mac, natively?
//
// `archThreeVerdict` is pure: it judges evidence read beforehand. `readHostEvidence` reads that evidence
// through a runner it is given (`/usr/sbin/sysctl -n <name>`, `/usr/bin/uname -m`); it collects no serial
// number, hardware UUID or anything else that names the machine or its owner.
//
// The rules:
//   - an arm64 run: not applicable (ARCH-3 is the Intel check);
//   - PASS only on positive evidence of every part: uname -m x86_64, a GenuineIntel CPU, no arm64 capability,
//     no translation, no virtual machine, and the app's own runtime and executable x86_64. The run's `arch`
//     alone never passes, and `arch(1)` answering i386 on an Intel Mac is not read at all;
//   - Apple Silicon (arm64 capability, an "Apple" CPU, uname arm64 or a translated process): BLOCKED, the x64
//     package ran under Rosetta;
//   - a virtual machine: BLOCKED;
//   - anything that could not be read, or Intel and Apple evidence at once: BLOCKED;
//   - a native Intel Mac whose app runtime or executable is not x86_64: FAIL.
//
// On an Intel Mac `sysctl.proc_translated` and `hw.optional.arm64` do not exist ("unknown oid"): translation is
// impossible there, so an absent oid counts as "not translated" / "no arm64", never an unread one.

const ABSENT = 'absent';

/** One sysctl value: `{ state: 'value', value }`, `{ state: 'absent' }` (unknown oid) or `{ state: 'unreadable', reason }`. */
export function sysctlValue(result) {
  if (!result || result.error) return { state: 'unreadable', reason: String(result?.error ?? 'not run') };
  if (result.status === 0) return { state: 'value', value: String(result.stdout ?? '').trim() };
  if (/unknown oid/i.test(String(result.stderr ?? ''))) return { state: ABSENT };
  return { state: 'unreadable', reason: `exit ${result.status}` };
}

/** The evidence ARCH-3 needs. `run(command, args)` returns `{ status, stdout, stderr, error }` like spawnSync. */
export function readHostEvidence(run) {
  const sysctl = (name) => sysctlValue(run('/usr/sbin/sysctl', ['-n', name]));
  const uname = run('/usr/bin/uname', ['-m']);
  return {
    uname: uname && !uname.error && uname.status === 0 ? { state: 'value', value: String(uname.stdout).trim() } : { state: 'unreadable', reason: 'uname -m failed' },
    cpuVendor: sysctl('machdep.cpu.vendor'),
    cpuBrand: sysctl('machdep.cpu.brand_string'),
    arm64Capable: sysctl('hw.optional.arm64'),
    translated: sysctl('sysctl.proc_translated'),
    vmm: sysctl('kern.hv_vmm_present'),
  };
}

const value = (e) => (e?.state === 'value' ? e.value : null);

/**
 * `{ kind: 'pass' | 'fail' | 'blocked' | 'not-applicable', detail, host }`.
 * `run`: `{ arch: 'x64' | 'arm64', runtimeArch, executableKind }` — the run under test, its app's `process.arch` and `file -b` of its executable.
 * `host`: what `readHostEvidence` returned.
 */
export function archThreeVerdict(run, host) {
  if (run.arch === 'arm64') return { kind: 'not-applicable', detail: 'not applicable to the arm64 run', host: 'arm64 run' };
  if (run.arch !== 'x64') return { kind: 'blocked', detail: `unknown architecture under test: ${run.arch}`, host: 'unknown' };

  const unread = Object.entries(host ?? {})
    .filter(([, e]) => !e || e.state === 'unreadable')
    .map(([k]) => k);
  // uname, the CPU's name and the virtual-machine flag must exist. The vendor oid is absent on Apple Silicon and the
  // two Apple Silicon oids on Intel: absent is an answer there, unreadable never is.
  for (const required of ['uname', 'cpuBrand', 'vmm']) {
    if (host?.[required]?.state === ABSENT && !unread.includes(required)) unread.push(required);
  }
  if (unread.length) return { kind: 'blocked', detail: `host evidence could not be read: ${unread.sort().join(', ')}`, host: 'unknown' };

  const vmm = value(host.vmm);
  if (vmm !== '0') return { kind: 'blocked', detail: vmm === '1' ? 'a virtual machine, not a real Intel Mac' : `virtual-machine flag unclear: ${vmm}`, host: 'virtual machine' };

  const vendor = value(host.cpuVendor);
  const brand = value(host.cpuBrand);
  const uname = value(host.uname);
  const arm64 = host.arm64Capable.state === ABSENT ? '0' : value(host.arm64Capable);
  const translated = host.translated.state === ABSENT ? '0' : value(host.translated);

  const appleSigns = [arm64 === '1' && 'arm64-capable', translated === '1' && 'translated', /^Apple\b/.test(brand) && 'Apple CPU', uname === 'arm64' && 'uname arm64'].filter(Boolean);
  // uname is not a sign of Intel: under Rosetta a universal uname started by a translated process answers x86_64.
  const intelSigns = [vendor === 'GenuineIntel' && 'GenuineIntel', /\bIntel\b/.test(brand) && 'Intel CPU'].filter(Boolean);
  if (appleSigns.length && intelSigns.length) return { kind: 'blocked', detail: `conflicting host evidence: ${[...appleSigns, ...intelSigns].join(', ')}`, host: 'unknown' };
  if (appleSigns.length) return { kind: 'blocked', detail: 'not available: x64 ran under Rosetta on Apple Silicon', host: 'Apple Silicon (x64 under Rosetta)' };

  const nativeIntel = intelSigns.length === 2 && uname === 'x86_64' && arm64 === '0' && translated === '0';
  if (!nativeIntel) return { kind: 'blocked', detail: `not shown to be a native Intel Mac: vendor ${vendor}, uname ${uname}, arm64 ${arm64}, translated ${translated}`, host: 'unknown' };

  const exe = String(run.executableKind ?? '');
  if (run.runtimeArch !== 'x64' || !exe.includes('x86_64') || exe.includes('arm64')) {
    return { kind: 'fail', detail: `native Intel Mac, but the app's runtime is ${run.runtimeArch} and its executable is "${exe.trim()}"`, host: 'native Intel' };
  }
  return { kind: 'pass', detail: 'native Intel Mac: uname x86_64, GenuineIntel, not translated, no virtual machine; runtime x64, executable x86_64', host: 'native Intel' };
}
