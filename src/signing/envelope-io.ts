import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { walkApp } from './collect';
import { parseCodesignDetails, parseEntitlements } from './details';
import {
  ENVELOPE_FORMAT,
  bundleDigest,
  canonicalMachODigest,
  flagNames,
  isSignatureResource,
  libraryValidationOf,
  redactRequirement,
  redactTeamId,
  teamIdDigest,
  signatureTypeOf,
  type Envelope,
  type EnvelopeComponent,
} from './envelope';
import { signingOrder } from './plan';

/*
 * Reads a real Renaski.app into its signing envelope (src/signing/envelope.ts, DR-F7-T1). It only reads: `codesign`
 * is run with `-d` (display) and `--verify`, never with `--sign`, and no keychain is opened. Paths are relative to the
 * app; a codesign message keeps only its last line with the app's path replaced by `<app>`.
 */

function codesign(args: string[]): { status: number | null; out: string } {
  const r = spawnSync('codesign', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, out: `${r.stderr ?? ''}\n${r.stdout ?? ''}` };
}

function plistValue(file: string, key: string): string | null {
  const r = spawnSync('plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The last line of a codesign message, with the app's path and anything personal taken out. */
function message(text: string, app: string): string {
  const line = text.trim().split('\n').filter(Boolean).pop() ?? 'unknown';
  return line.split(app).join('<app>').replace(/\/(Users|private|var|Volumes|home)\/[^\s:]*/g, '<path>');
}

function component(app: string, rel: string, kind: 'file' | 'bundle', architectures: string[], contentDigest: string): EnvelopeComponent {
  const target = rel === '' ? app : path.join(app, rel);
  const d = codesign(['-dvvv', target]);
  const info = parseCodesignDetails(d.out);
  const cdhash = /^CDHash=([0-9a-f]+)$/m.exec(d.out)?.[1] ?? null;
  const r = codesign(['-d', '-r-', target]);
  const dr = /designated\s*=>\s*(.+)$/m.exec(r.out)?.[1] ?? null;
  const e = codesign(['-d', '--xml', '--entitlements', '-', target]);
  const entitlements = info.signed && e.status === 0 ? parseEntitlements(e.out) : [];
  const flags = flagNames(info.flags);
  return {
    path: rel,
    kind,
    signed: info.signed,
    signatureType: signatureTypeOf(info.signed, info.adhoc, info.authorities),
    identifier: info.identifier,
    teamId: redactTeamId(info.teamId),
    teamIdSha256: teamIdDigest(info.teamId),
    flags,
    hardenedRuntime: info.hardenedRuntime,
    entitlements,
    libraryValidation: libraryValidationOf(info.signed, flags, entitlements),
    architectures,
    designatedRequirement: info.signed ? (redactRequirement(dr) ?? '') : null,
    cdhash: info.signed ? cdhash : null,
    contentDigest,
  };
}

/** Every file and link of the app by relative path: code without its signature, the rest as it is. */
function fileDigests(app: string, machO: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (abs: string, rel: string): void => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const next = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) out.set(r, crypto.createHash('sha256').update(`link\0${fs.readlinkSync(next)}`).digest('hex'));
      else if (e.isDirectory()) visit(next, r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(next);
        out.set(r, machO.has(r) ? canonicalMachODigest(buf) : crypto.createHash('sha256').update(buf).digest('hex'));
      }
    }
  };
  visit(app, '');
  return out;
}

export function captureEnvelope(appPath: string): Envelope {
  const app = fs.realpathSync(appPath);
  const collected = walkApp(app);
  if (collected.unreadable.length > 0) throw new Error(`unreadable Mach-O files: ${collected.unreadable.join(', ')}`);
  const machO = new Set(collected.machO.map((m) => m.path));
  const archs = new Map(collected.machO.map((m) => [m.path, [...new Set(m.slices.map((s) => s.arch))].sort()]));
  const digests = fileDigests(app, machO);
  const order = signingOrder([...machO], collected.bundles);
  const components = order.map((u) =>
    component(app, u.path, u.kind, u.kind === 'file' ? (archs.get(u.path) ?? []) : [], u.kind === 'file' ? digests.get(u.path)! : bundleDigest(u.path, digests)),
  );
  const infoPlist = path.join(app, 'Contents', 'Info.plist');
  const bundleId = plistValue(infoPlist, 'CFBundleIdentifier');
  const executable = plistValue(infoPlist, 'CFBundleExecutable');
  if (!bundleId || !executable) throw new Error('the app has no CFBundleIdentifier or CFBundleExecutable');
  const verify = codesign(['--verify', '--strict', '--deep', app]);
  const resources: Record<string, string> = {};
  for (const [p, d] of [...digests.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) if (!machO.has(p) && !isSignatureResource(p)) resources[p] = d;
  return {
    format: ENVELOPE_FORMAT,
    app: path.basename(app),
    bundleId,
    architectures: archs.get(`Contents/MacOS/${executable}`) ?? [],
    verify: { strictDeep: verify.status === 0, error: verify.status === 0 ? null : message(verify.out, app) },
    signingOrder: order.map((u) => u.path),
    components,
    resources,
  };
}
