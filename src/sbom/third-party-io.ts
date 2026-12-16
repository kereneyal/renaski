import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { THIRD_PARTY_PREFIX, parseThirdPartyIndex, type ThirdPartyIndex } from './third-party';
import { lgplRecordProblems, parseLgplSources, type LgplSources } from './lgpl-sources';
import { sourceArchivesFor, type SourceArchives } from './lgpl-policy';
import { releasesPageUrl } from '../release-source';

/*
 * Reads the record of third-party licence texts (`third-party/licenses/`) and
 * holds every text to the hash the record states: a text edited by hand, or
 * swapped, stops the build instead of reaching the notices (ADR 1064, P3-0b).
 */

export interface ThirdParty {
  index: ThirdPartyIndex;
  /** Reads a licence file of the package, or, for the record's own prefix, one of the record's texts. */
  readText: (root: string) => (file: string) => string | null;
}

export function loadThirdParty(repoRoot: string): ThirdParty {
  const dir = path.join(repoRoot, 'third-party', 'licenses');
  const index = parseThirdPartyIndex(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  for (const entry of index.components) {
    for (const file of entry.files) {
      const want = entry.fileSha256[file];
      const have = createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex');
      if (want !== have) throw new Error(`third-party/licenses/${file} does not match the hash recorded for ${entry.id}`);
    }
  }
  const read = (abs: string): string | null => {
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  };
  return {
    index,
    readText: (root) => (file) => (file.startsWith(THIRD_PARTY_PREFIX) ? read(path.join(dir, file.slice(THIRD_PARTY_PREFIX.length))) : read(path.join(root, file))),
  };
}

/**
 * The pinned corresponding source of the LGPL libraries (`third-party/lgpl-sources.json`), held to the other records
 * that name them: the Electron pin of desktop/package.json and the licence record. A difference stops the build.
 */
export function loadLgplSources(repoRoot: string, index: ThirdPartyIndex): LgplSources {
  const pins = parseLgplSources(fs.readFileSync(path.join(repoRoot, 'third-party', 'lgpl-sources.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const problems = lgplRecordProblems(pins, { electronPin: pkg.devDependencies?.electron ?? pkg.dependencies?.electron, index });
  if (problems.length > 0) throw new Error(`third-party/lgpl-sources.json does not agree with the other records:\n  ${problems.join('\n  ')}`);
  return pins;
}

/** The source archives the notices name: the pins' files, and the releases page of the repository package.json names. */
export function loadSourceArchives(repoRoot: string, pins: LgplSources): SourceArchives {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { repository?: unknown };
  const releasesUrl = releasesPageUrl(pkg.repository);
  if (!releasesUrl) throw new Error('package.json names no GitHub repository, so the notices cannot say where the source archives are published');
  return sourceArchivesFor(pins, releasesUrl);
}
