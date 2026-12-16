/*
 * `npm run desktop:replace-ffmpeg-drill -- --app <built Renaski.app> --replacement <libffmpeg.dylib> --arch arm64|x64 --out <report.json> [--no-launch]`
 *
 * F7 Phase A (legal-lgpl): the LGPL replacement of FFmpeg, drilled on an ad hoc build. In a new folder under the
 * temporary folder it copies the app, replaces libffmpeg.dylib and re-signs the copy ad hoc from the inside out
 * (desktop:replace-ffmpeg), runs the packaged shell drill on the copy with the replacement's digest, so the drill
 * proves that the library every process mapped is that file and that the launcher, PostgreSQL and the dashboard come
 * up, then rolls the copy back and checks it is the copy it was, and removes the folder. The built app is never
 * changed. Nothing here signs with an identity, reads a keychain or reaches Apple. This is not F7 under a Developer
 * ID (Phase B), and it does not pass legal-lgpl.
 *
 * DR-F7-T2: the replace step also proves the seal broke once the library was replaced, and holds the signing envelope
 * after re-signing to the one before (src/signing/envelope.ts); both envelopes are kept beside the report. With
 * `--no-launch` the app is not started (any architecture): the drill then shows the signatures only. The verdict is
 * PASS, FAIL or BLOCKED (the copy's programs enforce library validation, which an ad hoc library cannot meet).
 *
 * F7 Phase B, with the owner's authorization only: given the three Developer ID test-copy flags
 * (`--f7-test-copy-identity <SHA-1> --f7-expect-team <TEAM> --f7-phase-b-authorized`, src/signing/devid-test-copy.ts)
 * the copy is first signed with that identity (`devid-sign`), then replaced and re-signed by the same identity, and
 * rolled back to its signed state. The built app is still never changed, and nothing is notarized or sent anywhere
 * but Apple's timestamp server. The drill's report is leak-checked like every other F7 report.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPrivateTerms } from '../privacy/terms-source';
import { treeDigest } from '../release/digest';
import { TEST_COPY_FLAGS, phaseBForbiddenFlags } from '../signing/devid-test-copy';
import { evidenceLeaks } from '../signing/envelope';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';

const ROOT = path.resolve(__dirname, '..', '..');
const TSX = path.join(ROOT, 'node_modules', '.bin', 'tsx');

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

interface Step {
  step: string;
  ok: boolean;
  detail: string;
}

function main(): number {
  const asked = [...liveRequests(process.argv.slice(2)), ...phaseBForbiddenFlags(process.argv.slice(2))];
  if (asked.length > 0) {
    // Only the flags' names are printed, never a value that came with them (an identity's name, a path).
    process.stderr.write(refusalMessage(asked.map((a) => a.split('=')[0]!)));
    return LIVE_REFUSED_EXIT;
  }
  const app = arg('app');
  const replacement = arg('replacement');
  const arch = arg('arch');
  const outFile = arg('out');
  const launch = !process.argv.includes('--no-launch');
  // Phase B: the three test-copy flags are passed on as given; desktop:replace-ffmpeg checks and resolves them.
  const devid = Object.values(TEST_COPY_FLAGS).some((f) => process.argv.includes(f));
  const testCopyArgs = devid ? [TEST_COPY_FLAGS.identity, arg('f7-test-copy-identity') ?? '', TEST_COPY_FLAGS.team, arg('f7-expect-team') ?? '', ...(process.argv.includes(TEST_COPY_FLAGS.authorized) ? [TEST_COPY_FLAGS.authorized] : [])] : [];
  if (!app || !replacement || (arch !== 'arm64' && arch !== 'x64') || !outFile) {
    process.stderr.write('Usage: desktop:replace-ffmpeg-drill -- --app <Renaski.app> --replacement <libffmpeg.dylib> --arch arm64|x64 --out <report.json> [--no-launch]\n');
    return 2;
  }
  if (launch && arch !== (process.arch === 'arm64' ? 'arm64' : 'x64')) {
    process.stderr.write(`this drill runs the app, and a ${arch} app does not run natively on this ${process.arch} machine\n`);
    return 2;
  }
  const builtDigest = treeDigest(path.resolve(app));
  const replacementDigest = treeDigest(path.resolve(replacement));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-ffmpeg-drill-'));
  const copy = path.join(work, 'Renaski.app');
  const steps: Step[] = [];
  const run = (step: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env, cwd = ROOT): { status: number | null; out: string } => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 40 * 60_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    steps.push({ step, ok: r.status === 0, detail: out.split('\n').filter(Boolean).slice(-4).join(' | ').replaceAll(work, '<work>').slice(0, 600) });
    return { status: r.status, out };
  };
  let report: unknown = null;
  let replaceExit: number | null = null;
  let drillLines: string[] = [];
  try {
    run('copy', TSX, ['src/scripts/ffmpeg-replace.ts', 'copy', '--from', path.resolve(app), '--work', work]);
    if (devid) {
      const signRep = path.join(work, 'devid-sign-report.json');
      run('Developer ID test-copy signing', TSX, ['src/scripts/ffmpeg-replace.ts', 'devid-sign', '--app', copy, ...testCopyArgs, '--report', signRep]);
      for (const f of ['devid-sign-report.json', 'devid-sign-report.envelope.json']) {
        if (fs.existsSync(path.join(work, f))) fs.copyFileSync(path.join(work, f), `${path.resolve(outFile).replace(/\.json$/, '')}.${f}`);
      }
    }
    const rep = path.join(work, 'replace-report.json');
    const replaced = run('replace', TSX, ['src/scripts/ffmpeg-replace.ts', 'replace', '--app', copy, '--replacement', path.resolve(replacement), '--arch', arch, ...(devid ? testCopyArgs : ['--ad-hoc']), '--report', rep]);
    replaceExit = replaced.status;
    report = fs.existsSync(rep) ? JSON.parse(fs.readFileSync(rep, 'utf8')) : null;
    // Keep both envelopes beside the drill's report: the work folder is removed below.
    for (const which of ['before', 'after']) {
      const from = path.join(work, `replace-report.envelope-${which}.json`);
      if (fs.existsSync(from)) fs.copyFileSync(from, `${path.resolve(outFile).replace(/\.json$/, '')}.envelope-${which}.json`);
    }
    // The file the app must map: ad hoc, the replacement as signed ad hoc; Developer ID, the library as it is after re-signing (a timestamped signature differs each time).
    const r = report as { replacementSigned?: string | null; libraryAfter?: string | null } | null;
    const signed = (devid ? r?.libraryAfter : r?.replacementSigned) ?? null;
    if (replaced.status === 0 && signed) {
      if (launch) {
        // The library the app must map is the replacement as signed ad hoc (signing writes into the file; ad hoc signing of the same bytes gives the same bytes).
        const drill = run('shell drill of the replaced copy', process.execPath, ['scripts/shell-drill.mjs'], { ...process.env, RENASKI_DRILL_APP: copy, RENASKI_DRILL_EXPECT_FFMPEG_SHA256: signed }, path.join(ROOT, 'desktop'));
        drillLines = drill.out.split('\n').filter((l) => /^(ok|FAIL)\s/.test(l) || /checks held/.test(l));
      }
      run('rollback', TSX, ['src/scripts/ffmpeg-replace.ts', 'rollback', '--app', copy]);
      const copyRecord = JSON.parse(fs.readFileSync(path.join(work, 'replace-copy.json'), 'utf8')) as { copyDigest: string; testCopySigned?: { digest: string } };
      const back = treeDigest(copy);
      // Phase B rolls back to the copy as the Developer ID signed it; Phase A to the copy as made, which is the built app.
      const want = devid ? copyRecord.testCopySigned?.digest : copyRecord.copyDigest;
      steps.push({ step: 'the copy is back to its digest', ok: back === want && (devid || back === builtDigest), detail: `${back.slice(0, 12)}… (built app ${builtDigest.slice(0, 12)}…)` });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    steps.push({ step: 'the work folder is removed', ok: !fs.existsSync(work), detail: '<work>' });
    steps.push({ step: 'the built app is unchanged', ok: treeDigest(path.resolve(app)) === builtDigest, detail: builtDigest.slice(0, 12) });
  }
  const passed = steps.every((s) => s.ok);
  // BLOCKED: the replace step refused only because the copy's programs enforce library validation (exit 5), and the copy is untouched.
  const blocked = replaceExit === 5 && steps.filter((s) => s.step !== 'replace').every((s) => s.ok);
  const verdict = passed ? 'PASS' : blocked ? 'BLOCKED' : 'FAIL';
  const summary = { format: 'renaski-ffmpeg-replace-drill/2', phase: devid ? 'B (Developer ID test copy)' : 'A (ad hoc)', arch, launched: launch, verdict, passed, builtAppSha256: builtDigest, replacementSha256: replacementDigest, steps, drill: drillLines, replaceReport: report };
  const text = `${JSON.stringify(summary, null, 2)}\n`;
  // The drill's own report is held to the same leak check as the replacement's: nothing is written otherwise.
  const leaks = evidenceLeaks(text, loadPrivateTerms().terms, devid ? [arg('f7-test-copy-identity') ?? '', arg('f7-expect-team') ?? ''] : []);
  if (leaks.length > 0) {
    process.stderr.write(`the drill report would hold ${leaks.join(', ')}: it was not written\n`);
    return 6;
  }
  fs.writeFileSync(path.resolve(outFile), text, { mode: 0o600 });
  for (const s of steps) process.stdout.write(`${s.ok ? 'ok  ' : 'FAIL'}  ${s.step}\n`);
  process.stdout.write(`\n${verdict}${launch ? '' : ' (signatures only: the app was not started)'}. ${devid ? 'This is a Developer ID test-copy drill: nothing was notarized or distributed' : 'This is an ad hoc drill: it is not F7 under a Developer ID'}, and legal-lgpl stays open.\n`);
  return verdict === 'PASS' ? 0 : verdict === 'BLOCKED' ? 5 : 1;
}

process.exit(main());
