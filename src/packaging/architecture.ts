/*
 * Which CPU a packaged Renaski.app is built for (the x64 fix). Pure: it decides
 * from the requested architecture and the slices each Mach-O file carries, and
 * never reads the disk. The I/O is `architecture-io.ts`.
 *
 * Electron's installer downloads the arm64 build when an x64 Node runs under
 * Rosetta on Apple Silicon and no architecture is given (install.js), so the
 * installer's architecture is always passed explicitly here, never inherited
 * from the Node running the build.
 */
import { type Slice } from '../sbom/macho';

export type Cpu = 'arm64' | 'x64';

/** The Mach-O slice a requested architecture needs in every native file. */
export function sliceFor(cpu: Cpu): Slice {
  return cpu === 'arm64' ? 'arm64' : 'x86_64';
}

/** The variables for Electron's installer: the architecture it downloads is the requested one, whatever Node runs it. */
export function electronInstallEnv(cpu: Cpu): Record<string, string> {
  return { npm_config_arch: cpu, ELECTRON_INSTALL_ARCH: cpu };
}

/** A file the check reads: its path in the app and the slices its first bytes showed (null when they are not a Mach-O). */
export interface ReadFile {
  path: string;
  slices: Slice[] | null;
}

/**
 * Every problem with the architecture of the packed app. Empty only when the
 * main executable and the Electron framework both carry the requested slice,
 * and no other Mach-O file carries a slice set that lacks it (a universal file
 * with the slice passes; a thin file of the other CPU does not).
 */
export function architectureProblems(files: readonly ReadFile[], cpu: Cpu, required: readonly string[]): string[] {
  const want = sliceFor(cpu);
  const problems: string[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const path of required) {
    const file = byPath.get(path);
    if (!file) problems.push(`${path} is missing from the app`);
    else if (file.slices === null) problems.push(`${path} is not a Mach-O file: its architecture cannot be read`);
    else if (!file.slices.includes(want)) problems.push(`${path} carries ${file.slices.join(', ')}, not ${want}`);
  }
  for (const file of files) {
    if (file.slices === null || file.slices.includes(want)) continue;
    problems.push(`${file.path} carries ${file.slices.join(', ')}, not ${want}`);
  }
  return problems;
}

/** The Mach-O files the check must find in every app: the executable the user starts, and Electron's own framework. */
export function requiredMachO(appName: string): [string, string] {
  return [`Contents/MacOS/${appName}`, 'Contents/Frameworks/Electron Framework.framework/Electron Framework'];
}
