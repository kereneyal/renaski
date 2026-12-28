/**
 * The rule for the Microsoft Visual C++ Runtime prerequisite: skip it only when an x64 runtime of the
 * minimum version or newer is installed. desktop/nsis/installer.nsh mirrors this rule in NSIS; a test
 * holds the two to the same minimum.
 */

export type PrereqDecision =
  | { action: 'skip' }
  | { action: 'install' }
  | { action: 'refuse'; reason: string };

/** "14.52.37025.0" → [14, 52, 37025, 0]; null when the text is not four numbers. */
export function parseVersion(text: string): [number, number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!m) return null;
  const [major, minor, bld, rbld] = m.slice(1).map(Number) as [number, number, number, number];
  return [major, minor, bld, rbld];
}

/** True when `installed` is `minimum` or newer, compared part by part. */
export function versionAtLeast(installed: string, minimum: string): boolean {
  const a = parseVersion(installed);
  const b = parseVersion(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 4; i++) {
    if (a[i]! > b[i]!) return true;
    if (a[i]! < b[i]!) return false;
  }
  return true;
}

/**
 * What the installer does. `installed` is the x64 runtime found in the registry, or null when none.
 * A silent install never runs Microsoft's installer: it skips only when the runtime is already new enough,
 * and otherwise refuses, so nothing is installed partly.
 */
export function prerequisiteDecision(installed: string | null, minimum: string, silent: boolean): PrereqDecision {
  if (installed !== null && parseVersion(installed) === null) {
    return { action: 'refuse', reason: `the installed Microsoft runtime version "${installed}" cannot be read` };
  }
  if (installed !== null && versionAtLeast(installed, minimum)) return { action: 'skip' };
  if (silent) {
    return { action: 'refuse', reason: `Renaski needs Microsoft Visual C++ Runtime ${minimum} or newer (x64); run Setup without silent mode to install it` };
  }
  return { action: 'install' };
}

/**
 * ADR 1081: setup downloads Microsoft's installer at install time instead of carrying it.
 * desktop/nsis/vc-runtime-fetch.ps1 is the check that runs on the machine; these are its values,
 * and a test holds the script and the installer to them.
 */
export const FETCH = {
  url: 'https://aka.ms/vc14/vc_redist.x64.exe',
  publisher: 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US',
  root: /^CN=Microsoft Root Certificate Authority/,
  host: /(^|\.)microsoft\.com$/,
  minBytes: 5 * 1024 * 1024,
  maxBytes: 100 * 1024 * 1024,
} as const;

/** The fetch script's exit codes, as setup reads them. */
export const FETCH_EXIT = { ok: 0, download: 10, signature: 11, publisher: 12, product: 13, origin: 14, script: 15 } as const;

/** What the check on the machine read about the downloaded file. */
export interface DownloadedFacts {
  finalUrl: string | null;
  bytes: number;
  authenticodeStatus: string;
  signer: string | null;
  chainRoot: string | null;
  productName: string | null;
  companyName: string | null;
  fileVersion: string | null;
}

/** The exit code vc-runtime-fetch.ps1 gives for these facts, in its own order of checks. */
export function fetchVerdict(facts: DownloadedFacts, minimum: string): number {
  let final: URL | null = null;
  try { final = facts.finalUrl ? new URL(facts.finalUrl) : null; } catch { final = null; }
  if (!final || final.protocol !== 'https:' || !FETCH.host.test(final.hostname)) return FETCH_EXIT.origin;
  if (facts.bytes < FETCH.minBytes || facts.bytes > FETCH.maxBytes) return FETCH_EXIT.origin;
  if (facts.authenticodeStatus !== 'Valid') return FETCH_EXIT.signature;
  if (facts.signer !== FETCH.publisher) return FETCH_EXIT.publisher;
  if (!facts.chainRoot || !FETCH.root.test(facts.chainRoot)) return FETCH_EXIT.publisher;
  if (!/^Microsoft Visual C\+\+/.test(facts.productName ?? '') || facts.companyName !== 'Microsoft Corporation') return FETCH_EXIT.product;
  const version = (facts.fileVersion ?? '').replace(/[^\d.].*$/, '');
  if (!versionAtLeast(version, minimum)) return FETCH_EXIT.product;
  return FETCH_EXIT.ok;
}

/** What Microsoft's installer's exit code means to setup (installer.nsh mirrors it). */
export type RedistOutcome = 'installed' | 'restart' | 'cancelled' | 'no-permission' | 'failed';
export function redistOutcome(code: number): RedistOutcome {
  if (code === 0 || code === 1638) return 'installed';
  if (code === 3010) return 'restart';
  if (code === 1602) return 'cancelled';
  if (code === 1223 || code === 5) return 'no-permission';
  return 'failed';
}
