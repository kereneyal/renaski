import { test } from 'node:test';
import assert from 'node:assert/strict';

// The install QA's ARCH-3 rule (desktop/scripts/arch-three.mjs): plain JS run by install-qa.mjs without a build.
type Evidence = { state: 'value'; value: string } | { state: 'absent' } | { state: 'unreadable'; reason: string };
type Host = Record<'uname' | 'cpuVendor' | 'cpuBrand' | 'arm64Capable' | 'translated' | 'vmm', Evidence> & Record<string, unknown>;
type Run = { arch: string; runtimeArch: string; executableKind: string };
type Verdict = { kind: 'pass' | 'fail' | 'blocked' | 'not-applicable'; detail: string; host: string };
type SpawnResult = { status: number | null; stdout?: string; stderr?: string; error?: unknown };

// @ts-expect-error — plain JS with no declaration file; the shape is asserted below.
const mod = import('../../desktop/scripts/arch-three.mjs') as Promise<{
  archThreeVerdict: (run: Run, host: Host) => Verdict;
  readHostEvidence: (run: (cmd: string, args: string[]) => SpawnResult) => Host;
  sysctlValue: (result: SpawnResult | undefined) => Evidence;
}>;

const v = (value: string): Evidence => ({ state: 'value', value });
const ABSENT: Evidence = { state: 'absent' };
const UNREADABLE: Evidence = { state: 'unreadable', reason: 'exit 1' };

/** What a physical Intel Mac on macOS 15 answers: the two Apple Silicon oids do not exist. */
const intel = (over: Partial<Host> = {}): Host => ({
  uname: v('x86_64'),
  cpuVendor: v('GenuineIntel'),
  cpuBrand: v('Intel(R) Core(TM) i7-7920HQ CPU @ 3.10GHz'),
  arm64Capable: ABSENT,
  translated: ABSENT,
  vmm: v('0'),
  ...over,
});
/** An Apple Silicon Mac, read by a native sysctl: arm64-capable, an Apple CPU, no Intel vendor oid. */
const appleSilicon = (over: Partial<Host> = {}): Host => ({
  uname: v('arm64'),
  cpuVendor: ABSENT,
  cpuBrand: v('Apple M2 Pro'),
  arm64Capable: v('1'),
  translated: v('0'),
  vmm: v('0'),
  ...over,
});
const X64: Run = { arch: 'x64', runtimeArch: 'x64', executableKind: 'Mach-O 64-bit executable x86_64' };

test('a real Intel Mac running the x64 package natively: PASS', async () => {
  const { archThreeVerdict } = await mod;
  const r = archThreeVerdict(X64, intel());
  assert.equal(r.kind, 'pass');
  assert.equal(r.host, 'native Intel');
});

test('Intel with arch(1) answering i386 still passes: arch is never read', async () => {
  const { archThreeVerdict } = await mod;
  assert.equal(archThreeVerdict(X64, intel({ arch: v('i386') })).kind, 'pass');
});

test('Intel where sysctl.proc_translated and hw.optional.arm64 exist and say 0: PASS', async () => {
  const { archThreeVerdict } = await mod;
  assert.equal(archThreeVerdict(X64, intel({ translated: v('0'), arm64Capable: v('0') })).kind, 'pass');
});

test('Apple Silicon with the x64 package (Rosetta): BLOCKED, never PASS', async () => {
  const { archThreeVerdict } = await mod;
  for (const host of [appleSilicon(), appleSilicon({ translated: v('1') }), appleSilicon({ uname: v('x86_64'), translated: v('1') })]) {
    const r = archThreeVerdict(X64, host);
    assert.equal(r.kind, 'blocked');
    assert.match(r.detail, /Rosetta/);
    assert.equal(r.host, 'Apple Silicon (x64 under Rosetta)');
  }
});

test('an arm64 run is not applicable, on any host', async () => {
  const { archThreeVerdict } = await mod;
  const arm: Run = { arch: 'arm64', runtimeArch: 'arm64', executableKind: 'Mach-O 64-bit executable arm64' };
  assert.equal(archThreeVerdict(arm, appleSilicon()).kind, 'not-applicable');
  assert.equal(archThreeVerdict(arm, intel()).kind, 'not-applicable');
});

test('a virtual machine is BLOCKED, Intel or not', async () => {
  const { archThreeVerdict } = await mod;
  const r = archThreeVerdict(X64, intel({ vmm: v('1') }));
  assert.equal(r.kind, 'blocked');
  assert.match(r.detail, /virtual machine/);
  assert.equal(archThreeVerdict(X64, intel({ vmm: v('2') })).kind, 'blocked');
});

test('a sysctl that cannot be read is BLOCKED, whichever it is', async () => {
  const { archThreeVerdict } = await mod;
  for (const key of ['uname', 'cpuVendor', 'cpuBrand', 'arm64Capable', 'translated', 'vmm'] as const) {
    const r = archThreeVerdict(X64, intel({ [key]: UNREADABLE }));
    assert.equal(r.kind, 'blocked', key);
    assert.match(r.detail, new RegExp(`could not be read: .*${key}`), key);
  }
});

test('uname, the CPU name and the VM flag must exist; an absent vendor can never pass', async () => {
  const { archThreeVerdict } = await mod;
  for (const key of ['uname', 'cpuVendor', 'cpuBrand', 'vmm'] as const) {
    assert.equal(archThreeVerdict(X64, intel({ [key]: ABSENT })).kind, 'blocked', key);
  }
});

test('conflicting evidence is BLOCKED: Intel and Apple Silicon signs at once', async () => {
  const { archThreeVerdict } = await mod;
  for (const over of [{ arm64Capable: v('1') }, { translated: v('1') }, { cpuBrand: v('Apple M1') }, { uname: v('arm64') }]) {
    const r = archThreeVerdict(X64, intel(over));
    assert.equal(r.kind, 'blocked', JSON.stringify(over));
    assert.match(r.detail, /conflicting/, JSON.stringify(over));
  }
});

test('never PASS on the run arch alone: an unknown vendor or a non-Intel brand is BLOCKED', async () => {
  const { archThreeVerdict } = await mod;
  assert.equal(archThreeVerdict(X64, intel({ cpuVendor: v('AuthenticAMD'), cpuBrand: v('AMD Ryzen 9') })).kind, 'blocked');
  assert.equal(archThreeVerdict(X64, intel({ cpuBrand: v('Unknown CPU') })).kind, 'blocked');
  assert.equal(archThreeVerdict({ arch: 'ia32', runtimeArch: 'x64', executableKind: 'x86_64' }, intel()).kind, 'blocked');
});

test('a native Intel Mac whose app is not x86_64 FAILS', async () => {
  const { archThreeVerdict } = await mod;
  assert.equal(archThreeVerdict({ ...X64, runtimeArch: 'arm64' }, intel()).kind, 'fail');
  assert.equal(archThreeVerdict({ ...X64, executableKind: 'Mach-O 64-bit executable arm64' }, intel()).kind, 'fail');
  assert.equal(archThreeVerdict({ ...X64, executableKind: 'Mach-O universal binary with 2 architectures: [x86_64] [arm64]' }, intel()).kind, 'fail');
});

test('sysctlValue: a value, an unknown oid (absent) and any other failure (unreadable)', async () => {
  const { sysctlValue } = await mod;
  assert.deepEqual(sysctlValue({ status: 0, stdout: 'GenuineIntel\n' }), { state: 'value', value: 'GenuineIntel' });
  assert.deepEqual(sysctlValue({ status: 1, stderr: "sysctl: unknown oid 'sysctl.proc_translated'" }), { state: 'absent' });
  assert.equal(sysctlValue({ status: 1, stderr: 'permission denied' }).state, 'unreadable');
  assert.equal(sysctlValue({ status: null, error: new Error('ENOENT') }).state, 'unreadable');
  assert.equal(sysctlValue(undefined).state, 'unreadable');
});

test('readHostEvidence asks sysctl and uname for these names only — no serial number, no hardware UUID', async () => {
  const { readHostEvidence } = await mod;
  const asked: string[] = [];
  const host = readHostEvidence((cmd, args) => {
    asked.push([cmd, ...args].join(' '));
    if (cmd === '/usr/bin/uname') return { status: 0, stdout: 'x86_64\n' };
    const answers: Record<string, string> = { 'machdep.cpu.vendor': 'GenuineIntel', 'machdep.cpu.brand_string': 'Intel(R) Core(TM) i7', 'kern.hv_vmm_present': '0' };
    const name = args[1] ?? '';
    return name in answers ? { status: 0, stdout: `${answers[name]}\n` } : { status: 1, stderr: `sysctl: unknown oid '${name}'` };
  });
  assert.deepEqual(asked.sort(), [
    '/usr/bin/uname -m',
    '/usr/sbin/sysctl -n hw.optional.arm64',
    '/usr/sbin/sysctl -n kern.hv_vmm_present',
    '/usr/sbin/sysctl -n machdep.cpu.brand_string',
    '/usr/sbin/sysctl -n machdep.cpu.vendor',
    '/usr/sbin/sysctl -n sysctl.proc_translated',
  ]);
  assert.ok(!asked.some((a) => /serial|uuid|IOPlatform|ioreg|system_profiler/i.test(a)));
  const { archThreeVerdict } = await mod;
  assert.equal(archThreeVerdict(X64, host).kind, 'pass');
});

test('a uname that fails is unreadable, and blocks', async () => {
  const { readHostEvidence, archThreeVerdict } = await mod;
  const host = readHostEvidence((cmd) => (cmd === '/usr/bin/uname' ? { status: null, error: new Error('ENOENT') } : { status: 0, stdout: '0\n' }));
  assert.equal(host.uname.state, 'unreadable');
  assert.equal(archThreeVerdict(X64, host).kind, 'blocked');
});
