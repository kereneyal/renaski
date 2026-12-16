import { createHash } from 'node:crypto';
import { attestationState, type AttestationFacts, type AttestationRecord } from './attestations';
import { GATES, type Artifact, type Gate } from './model';

/*
 * The evidence of a release run (ADR 1064, P3-M1b1 and b2a). Pure. Every
 * measurement a machine gate rests on is an entry in a hash-chained ledger,
 * bound to the digest of the artifact it measured: change the artifact and the
 * evidence stops matching; change an entry and the chain breaks. The chain starts
 * at a hash of the ledger's HEADER (what kind of run it was, the commit, the
 * privacy terms), so editing the header of a dry run to say "release" breaks every
 * entry after it; and every entry says where its evidence came from. Only
 * evidence a tool MEASURED can satisfy a release: a recorded replay or a
 * simulation never can, whatever the ledger says. The chain is tamper-evident,
 * not tamper-proof (nothing here is a secret), so a release approval does not rest
 * on the ledger alone: it re-verifies the artifacts on disk (pipeline.ts).
 */

/** `prepare` is the offline half of a release: an unsigned build measured through the pre-sign gates, never signed (prepare.ts). */
export type RunMode = 'dry-run' | 'engineering' | 'prepare' | 'release';
export type IdentityKind = 'none' | 'adhoc' | 'test' | 'developer-id';
export type TermSource = 'synthetic' | 'personal';
/** measured: a tool looked at the real artifact now. recorded: a stored output was replayed. simulated: made up for a rehearsal. */
export type EvidenceSource = 'measured' | 'recorded' | 'simulated';

export interface LedgerEntry {
  seq: number;
  at: string;
  step: string;
  gate?: string;
  artifact?: Artifact;
  /** The digest of the artifact measured; absent on a step that measured none. */
  sha256?: string;
  /** The kind of identity this step signed with, on the steps that sign. */
  identity?: IdentityKind;
  source: EvidenceSource;
  ok: boolean;
  detail: string;
  prev: string;
  hash: string;
}

export interface Ledger {
  format: 'renaski-release-ledger/2';
  mode: RunMode;
  commit: string;
  termSource: TermSource;
  entries: LedgerEntry[];
}

type Header = Pick<Ledger, 'format' | 'mode' | 'commit' | 'termSource'>;
const genesisOf = (h: Header): string => createHash('sha256').update(JSON.stringify([h.format, h.mode, h.commit, h.termSource])).digest('hex');
const hashOf = (e: Omit<LedgerEntry, 'hash'>): string => createHash('sha256').update(JSON.stringify(e)).digest('hex');

export function newLedger(init: { mode: RunMode; commit: string; termSource: TermSource }): Ledger {
  return { format: 'renaski-release-ledger/2', ...init, entries: [] };
}

export type NewEntry = Omit<LedgerEntry, 'seq' | 'prev' | 'hash' | 'source'> & { source?: EvidenceSource };

export function append(ledger: Ledger, e: NewEntry): Ledger {
  const prev = ledger.entries.at(-1)?.hash ?? genesisOf(ledger);
  const base = { ...e, source: e.source ?? 'measured', seq: ledger.entries.length + 1, prev };
  return { ...ledger, entries: [...ledger.entries, { ...base, hash: hashOf(base) }] };
}

export const ledgerHash = (ledger: Ledger): string => ledger.entries.at(-1)?.hash ?? genesisOf(ledger);

/** The identity the run signed with: what its signing entries say, never a header anyone can edit. 'none' before any signing. */
export function identityKindOf(ledger: Ledger): IdentityKind {
  return ledger.entries.find((e) => e.identity !== undefined)?.identity ?? 'none';
}

/** What is wrong with the ledger as a record: a broken chain, a gap, an entry about a gate that is not one, evidence about the wrong artifact, a signing identity that changed. */
export function ledgerProblems(ledger: Ledger, gates: readonly Gate[] = GATES): string[] {
  const problems: string[] = [];
  if (ledger.format !== 'renaski-release-ledger/2') problems.push(`the ledger format is ${String(ledger.format)}`);
  let prev = genesisOf(ledger);
  ledger.entries.forEach((e, i) => {
    const { hash, ...rest } = e;
    if (e.seq !== i + 1) problems.push(`entry ${i + 1} has the sequence number ${e.seq}`);
    if (e.prev !== prev) problems.push(i === 0 ? 'the first entry does not follow this ledger header: the header was edited, or the entries came from another run' : `entry ${e.seq}: the chain is broken (it does not follow the entry before it)`);
    if (hashOf(rest) !== hash) problems.push(`entry ${e.seq} (${e.step}) was changed after it was written`);
    prev = hash;
    if (e.gate) {
      const g = gates.find((x) => x.id === e.gate);
      if (!g) problems.push(`entry ${e.seq} is about ${e.gate}, which is not a gate`);
      else if (g.kind !== 'machine') problems.push(`entry ${e.seq} claims the attestation ${e.gate}: a machine cannot pass it`);
      else if (e.artifact !== g.artifact) problems.push(`entry ${e.seq} measured ${e.artifact ?? 'nothing'}, but ${e.gate} is about ${g.artifact}`);
    }
  });
  const kinds = new Set(ledger.entries.filter((e) => e.identity !== undefined).map((e) => e.identity));
  if (kinds.size > 1) problems.push(`the run signed with more than one kind of identity: ${[...kinds].join(', ')}`);
  return problems;
}

export type Digests = Partial<Record<Artifact, string>>;

export interface GateState {
  passed: boolean;
  /** Why not. */
  why?: string;
}

/**
 * Whether a gate holds now. `strict` is a release: the evidence must also have been MEASURED (never replayed or
 * simulated) and come from the right kind of run (the owner's own terms, a Developer ID). A rehearsal (`strict` false)
 * only asks that the evidence exists and still describes the artifact.
 */
export interface GateContext {
  record: AttestationRecord;
  ledger: Ledger;
  current: Digests;
  strict: boolean;
  /** What a release holds each passed attestation to; a release without it cannot check them, and refuses. */
  facts?: AttestationFacts;
}

export function gateState(gate: Gate, ctx: GateContext, seen: ReadonlySet<string> = new Set()): GateState {
  if (seen.has(gate.id)) return { passed: false, why: 'the gates depend on each other in a circle' };
  for (const n of gate.needs) {
    const dep = GATES.find((g) => g.id === n);
    if (!dep) return { passed: false, why: `it needs ${n}, which is not a gate` };
    const s = gateState(dep, ctx, new Set([...seen, gate.id]));
    if (!s.passed) return { passed: false, why: `it needs ${n}: ${s.why ?? 'not passed'}` };
  }
  if (gate.kind === 'attestation') {
    if (ctx.strict && !ctx.facts) return attestationState(ctx.record, gate.id).passed ? { passed: false, why: 'the facts the attestation is about were not given, so it cannot be checked' } : { passed: false, why: 'the attestation is open' };
    // The final image an attestation may be about is the one on disk now, never a digest the caller says.
    const facts = ctx.strict && ctx.facts ? { ...ctx.facts, subjects: { ...ctx.facts.subjects, notarizedDmgSha256: ctx.current['notarized-dmg'] } } : undefined;
    return attestationState(ctx.record, gate.id, facts);
  }
  const entry = [...ctx.ledger.entries].reverse().find((e) => e.gate === gate.id);
  if (!entry) return { passed: false, why: 'no evidence was recorded' };
  if (!entry.ok) return { passed: false, why: `the check failed: ${entry.detail}` };
  const now = ctx.current[gate.artifact];
  if (!entry.sha256 || !now) return { passed: false, why: `the ${gate.artifact} cannot be found to compare with the evidence` };
  if (entry.sha256 !== now) return { passed: false, why: `the ${gate.artifact} changed after it was checked (evidence ${entry.sha256.slice(0, 12)}, now ${now.slice(0, 12)})` };
  if (ctx.strict) {
    if (entry.source !== 'measured') return { passed: false, why: `the evidence was ${entry.source}, not measured on the real artifact: ${entry.source === 'recorded' ? 'a replayed output' : 'a simulation'} is never Apple's or the signer's word` };
    if (gate.requires?.personalTerms && ctx.ledger.termSource !== 'personal') return { passed: false, why: "it needs the owner's own privacy terms; this run used synthetic ones" };
    if (gate.requires?.developerId && identityKindOf(ctx.ledger) !== 'developer-id') return { passed: false, why: `it needs a Developer ID signature; this run signed with ${identityKindOf(ctx.ledger)}` };
  }
  return { passed: true };
}
