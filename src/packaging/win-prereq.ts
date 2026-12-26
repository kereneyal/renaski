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
