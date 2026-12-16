/*
 * `npm run signing:envelope -- capture --app <Renaski.app> --out <envelope.json>`
 * `npm run signing:envelope -- compare --before <a.json> --after <b.json> [--replaced <rel>[,<rel>…]] [--resigned <rel>[,<rel>…]] (`.` is the app) [--expect-adhoc] [--out <comparison.json>]`
 *
 * DR-F7-T1: the signing envelope of an app (src/signing/envelope.ts), captured as deterministic JSON, and the
 * comparison of two captures. `capture` refuses to write an envelope that misses a field or would show a personal
 * path, a certificate holder's name or a full Team ID. `compare` exits 1 on anything the allowance does not cover,
 * naming lost entitlements and a lost hardened runtime. It only reads: no signing, no keychain, no `security`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadPrivateTerms } from '../privacy/terms-source';
import { compareEnvelopes, envelopeProblems, evidenceLeaks, type Envelope } from '../signing/envelope';
import { captureEnvelope } from '../signing/envelope-io';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';

/** Names a signing identity or a keychain could hide behind: none is ever accepted here. */
const IDENTITY_FLAG = /identity|keychain|team|developer|cert/i;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
/** A comma-separated list of relative paths; `.` is the app itself. */
const list = (name: string): string[] => (arg(name) ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => (s === '.' ? '' : s));

function write(file: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  // The same check as every F7 report: personal paths, names, full Team IDs, credentials, keys and private terms.
  const leaks = evidenceLeaks(text, loadPrivateTerms().terms);
  if (leaks.length > 0) throw new Error(`refused to write ${path.basename(file)}: it would hold ${leaks.join(', ')}`);
  fs.writeFileSync(file, text, { mode: 0o600 });
}

function read(file: string): Envelope {
  const e = JSON.parse(fs.readFileSync(file, 'utf8')) as Envelope;
  const problems = envelopeProblems(e);
  if (problems.length > 0) throw new Error(`${path.basename(file)} is not a whole envelope:\n  ${problems.join('\n  ')}`);
  return e;
}

function capture(): number {
  const app = arg('app');
  const out = arg('out');
  if (!app || !out) throw new Error('capture needs --app <Renaski.app> --out <envelope.json>');
  if (fs.existsSync(out)) throw new Error('--out exists: an envelope is never overwritten');
  const e = captureEnvelope(path.resolve(app));
  const problems = envelopeProblems(e);
  if (problems.length > 0) throw new Error(`the envelope misses fields:\n  ${problems.join('\n  ')}`);
  write(out, e);
  const c = e.components;
  process.stdout.write(
    `envelope of ${e.app} (${e.bundleId}, ${e.architectures.join('+')}): ${c.length} signed pieces in order, ` +
      `${c.filter((x) => x.hardenedRuntime).length} with the hardened runtime, ${c.filter((x) => x.entitlements.length > 0).length} with entitlements, ` +
      `${c.filter((x) => !x.signed).length} unsigned; types ${[...new Set(c.map((x) => x.signatureType))].sort().join(',')}; ` +
      `codesign --verify --strict --deep: ${e.verify.strictDeep ? 'accepted' : `refused (${e.verify.error})`}; ${Object.keys(e.resources).length} other files\n`,
  );
  return 0;
}

function compare(): number {
  const before = arg('before');
  const after = arg('after');
  if (!before || !after) throw new Error('compare needs --before <a.json> --after <b.json>');
  const result = compareEnvelopes(read(before), read(after), { replaced: list('replaced'), resigned: list('resigned'), expectAdhoc: process.argv.includes('--expect-adhoc') });
  const out = arg('out');
  if (out) write(out, { format: 'renaski-signing-envelope-comparison/1', ...result });
  for (const p of result.problems) process.stdout.write(`  ${p}\n`);
  if (result.lostEntitlements.length > 0) process.stdout.write(`LOST ENTITLEMENTS on ${result.lostEntitlements.length} piece(s)\n`);
  if (result.lostHardenedRuntime.length > 0) process.stdout.write(`LOST HARDENED RUNTIME on ${result.lostHardenedRuntime.length} piece(s)\n`);
  process.stdout.write(`${result.ok ? 'SAME ENVELOPE' : 'CHANGED'}: ${result.changedSignatures.length} signature(s) changed, ${result.changedContent.length} content change(s), ${result.problems.length} problem(s)\n`);
  return result.ok ? 0 : 1;
}

try {
  const argv = process.argv.slice(2);
  const asked = [...liveRequests(argv), ...argv.filter((a) => a.startsWith('-') && IDENTITY_FLAG.test(a))];
  if (asked.length > 0) {
    process.stderr.write(refusalMessage(asked.map((a) => a.split('=')[0]!)));
    process.exit(LIVE_REFUSED_EXIT);
  }
  const cmd = argv[0];
  process.exit(cmd === 'capture' ? capture() : cmd === 'compare' ? compare() : (process.stderr.write('Usage: signing:envelope -- capture | compare (see the file header)\n'), 2));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
