import type { Evaluation } from './licenses';

/** What the inventory says about one thing in the package. */
export type Arch = 'arm64' | 'x64' | 'universal' | 'any';

export interface Component {
  /** Stable reference, unique: `npm:name@version@path` is too long, so the type, name and version. */
  ref: string;
  type: 'application' | 'library' | 'framework' | 'data';
  name: string;
  version: string;
  /** Package URL where one exists (`pkg:npm/...`); native parts use `pkg:generic/...`. */
  purl: string;
  arch: Arch;
  license: Evaluation;
  /** Who it comes from: the author or vendor, as the component states it. */
  supplier: string;
  /** Where the source or the release lives, when known. */
  source: string;
  /** How the version and licence were learned: a manifest, a string in a binary, a file name, or this repository's own record. */
  evidence: 'package.json' | 'binary-string' | 'file-name' | 'pinned-record' | 'repository' | 'third-party-record';
  /** The licence texts this component ships, relative to the package root; empty means none. */
  licenseFiles: string[];
  /** Folders the component occupies, relative to the package root (one level for npm, files for natives). */
  paths: string[];
  /** Native (Mach-O) files the component owns, with the CPU slices each carries: `path (arm64, x86_64)`. */
  binaries: string[];
  /** How well the version is known: from the package or a binary (`exact`), worked out from facts they state (`derived`), not known (`unresolved`), or a native part whose record does not match this package (`unbound`). npm packages and assets are `exact`. */
  resolution: 'exact' | 'derived' | 'unresolved' | 'unbound';
  /** Where the source of an LGPL library, as its authors distribute it, can be had. */
  correspondingSource: string[];
  /** How many files of the package belong to it. */
  fileCount: number;
  /** Anything a reader should know that is not a field. */
  notes: string[];
}

export type FindingLevel = 'blocker' | 'review' | 'info';

export interface Finding {
  level: FindingLevel;
  code: string;
  component: string;
  message: string;
}

export interface Inventory {
  arch: Arch;
  components: Component[];
  /** Files in the package no component claims: a component missing from the SBOM. */
  unclaimed: string[];
  /** Components that claim no file: declared but absent. */
  phantom: string[];
  findings: Finding[];
  fileCount: number;
}
