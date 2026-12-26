import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publicFile } from '../app-root';

/*
 * The browser tab's icon (owner decision 2026-12-24, docs/brand/quantum-sphinx/DECISION_REGISTER.md):
 * the Quantum Sphinx symbol QS-SYM-01, served byte-for-byte from src/web/public/brand/, the same file
 * the shell's BrandMark shows. The legacy renaski-mark.png is no longer the favicon.
 *
 * The query string is the file's own digest, not APP_VERSION: a browser keys its favicon cache by
 * the address, so an icon that changes inside one version (a development build, a checkout that was
 * not bumped) still reaches the tab, and an unchanged icon keeps its cached copy across upgrades.
 */

/** QS-SYM-01, by its path under src/web/public/ (served at /static/). */
const FAVICON_FILE = 'brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg';

/** How many hex digits of the SHA-256 the address carries. */
const DIGEST_CHARS = 12;

/** The favicon's address for these bytes. Pure. */
export function faviconHref(bytes: Uint8Array, file: string = FAVICON_FILE): string {
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, DIGEST_CHARS);
  return `/static/${file}?v=${digest}`;
}

/** Read once at start: the file is part of the install and does not change while it runs. */
export const FAVICON_HREF = faviconHref(readFileSync(publicFile(FAVICON_FILE)));
