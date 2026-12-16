import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttestationRecord } from './attestations';
import { append, gateState, identityKindOf, ledgerProblems, newLedger, type Ledger } from './ledger';
import { GATES } from './model';

const open: AttestationRecord = { format: 'renaski-release-attestations/3', attestations: [{ id: 'identity-final', status: 'open' }] };
const gate = (id: string) => GATES.find((g) => g.id === id)!;
const entry = (step: string, over: Partial<Parameters<typeof append>[1]> = {}): Parameters<typeof append>[1] => ({ at: '2026-11-25T00:00:00Z', step, ok: true, detail: 'ok', ...over });

const base = (): Ledger => newLedger({ mode: 'release', commit: 'abc', termSource: 'personal' });

test('ledger: a chain of entries verifies; a changed entry, a removed entry and a reordered one do not', () => {
  let l = base();
  l = append(l, entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: 'a'.repeat(64) }));
  l = append(l, entry('closure', { gate: 'native-closure', artifact: 'unsigned-app', sha256: 'a'.repeat(64) }));
  assert.deepEqual(ledgerProblems(l), []);
  const changed = { ...l, entries: l.entries.map((e, i) => (i === 0 ? { ...e, sha256: 'b'.repeat(64) } : e)) };
  assert.match(ledgerProblems(changed).join('|'), /was changed after it was written/);
  assert.match(ledgerProblems({ ...l, entries: l.entries.slice(1) }).join('|'), /sequence number|chain is broken/);
  assert.match(ledgerProblems({ ...l, entries: [l.entries[1]!, l.entries[0]!] }).join('|'), /sequence number|chain is broken/);
});

test('ledger: a machine cannot pass an attestation, and evidence must be about the gate\'s own artifact', () => {
  const a = append(base(), entry('x', { gate: 'identity-final', artifact: 'source', sha256: 'a'.repeat(64) }));
  assert.match(ledgerProblems(a).join('|'), /a machine cannot pass it/);
  const b = append(base(), entry('x', { gate: 'signing-verified', artifact: 'unsigned-app', sha256: 'a'.repeat(64) }));
  assert.match(ledgerProblems(b).join('|'), /measured unsigned-app, but signing-verified is about signed-app/);
  const c = append(base(), entry('x', { gate: 'nonsense', artifact: 'source' }));
  assert.match(ledgerProblems(c).join('|'), /not a gate/);
});

test('gate state: evidence counts only while the artifact is the one that was measured', () => {
  const h = 'a'.repeat(64);
  const l = append(base(), entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: h }));
  const ctx = (current: Record<string, string>, ledger = l) => ({ record: open, ledger, current, strict: true });
  assert.equal(gateState(gate('build-integrity'), ctx({ 'unsigned-app': h })).passed, true);
  assert.match(gateState(gate('build-integrity'), ctx({ 'unsigned-app': 'c'.repeat(64) })).why ?? '', /changed after it was checked/);
  assert.match(gateState(gate('build-integrity'), ctx({})).why ?? '', /cannot be found/);
  assert.match(gateState(gate('native-closure'), ctx({ 'unsigned-app': h })).why ?? '', /no evidence/);
});

test('gate state: a failed check is not a pass; an open attestation is not a pass; a gate needs what it needs', () => {
  const h = 'a'.repeat(64);
  const failed = append(base(), entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: h, ok: false, detail: 'dirty checkout' }));
  assert.match(gateState(gate('build-integrity'), { record: open, ledger: failed, current: { 'unsigned-app': h }, strict: true }).why ?? '', /the check failed: dirty checkout/);
  assert.match(gateState(gate('identity-final'), { record: open, ledger: base(), current: {}, strict: true }).why ?? '', /open/);
  const closure = append(base(), entry('closure', { gate: 'native-closure', artifact: 'unsigned-app', sha256: h }));
  assert.match(gateState(gate('native-closure'), { record: open, ledger: closure, current: { 'unsigned-app': h }, strict: true }).why ?? '', /it needs build-integrity/);
});

test('gate state: a release needs the owner\'s terms and a Developer ID; a rehearsal does not ask, and says so by not being a release', () => {
  const h = 'a'.repeat(64);
  const mk = (termSource: 'synthetic' | 'personal'): Ledger => {
    const l = newLedger({ mode: 'release', commit: 'abc', termSource });
    const l1 = append(l, entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: h }));
    return append(l1, entry('privacy', { gate: 'privacy-local', artifact: 'unsigned-app', sha256: h }));
  };
  const synthetic = mk('synthetic');
  assert.match(gateState(gate('privacy-local'), { record: open, ledger: synthetic, current: { 'unsigned-app': h }, strict: true }).why ?? '', /owner's own privacy terms/);
  assert.equal(gateState(gate('privacy-local'), { record: open, ledger: synthetic, current: { 'unsigned-app': h }, strict: false }).passed, true);
  assert.equal(gateState(gate('privacy-local'), { record: open, ledger: mk('personal'), current: { 'unsigned-app': h }, strict: true }).passed, true);
  const s = 'b'.repeat(64);
  const adhoc = append(base(), entry('verify', { gate: 'signing-verified', artifact: 'signed-app', sha256: s, identity: 'adhoc' }));
  assert.match(gateState(gate('signing-verified'), { record: open, ledger: adhoc, current: { 'signed-app': s }, strict: true }).why ?? '', /Developer ID/);
});

test('ledger: the header is part of the chain, so a dry run cannot be edited into a release', () => {
  const dry = newLedger({ mode: 'dry-run', commit: 'abc', termSource: 'synthetic' });
  const l = append(append(dry, entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: 'a'.repeat(64), source: 'simulated' })), entry('closure', { gate: 'native-closure', artifact: 'unsigned-app', sha256: 'a'.repeat(64) }));
  assert.deepEqual(ledgerProblems(l), []);
  for (const edit of [{ mode: 'release' as const }, { termSource: 'personal' as const }, { commit: 'zzz' }]) {
    assert.match(ledgerProblems({ ...l, ...edit }).join('|'), /header was edited/, JSON.stringify(edit));
  }
});

test('ledger: simulated or replayed evidence satisfies a rehearsal and never a release', () => {
  const h = 'a'.repeat(64);
  for (const source of ['simulated', 'recorded'] as const) {
    const l = append(base(), entry('build', { gate: 'build-integrity', artifact: 'unsigned-app', sha256: h, source }));
    const g = gate('build-integrity');
    assert.equal(gateState(g, { record: open, ledger: l, current: { 'unsigned-app': h }, strict: false }).passed, true);
    assert.match(gateState(g, { record: open, ledger: l, current: { 'unsigned-app': h }, strict: true }).why ?? '', new RegExp(`evidence was ${source}`));
  }
});

test('ledger: the signing identity is what the entries say, and two kinds in one run are a problem', () => {
  const a = append(base(), entry('sign', { identity: 'developer-id', artifact: 'signed-app', sha256: 'b'.repeat(64) }));
  assert.equal(identityKindOf(a), 'developer-id');
  assert.equal(identityKindOf(base()), 'none');
  const mixed = append(a, entry('sign-dmg', { identity: 'adhoc', artifact: 'signed-dmg', sha256: 'c'.repeat(64) }));
  assert.match(ledgerProblems(mixed).join('|'), /more than one kind of identity/);
});
