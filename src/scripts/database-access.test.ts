import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/*
 * Which scripts may open which database (incident 2026-12-20: the route smoke
 * wrote its fixtures into an owner's live database, because an unset
 * DATABASE_URL falls back to the install's own db.json).
 *
 * Every script in this folder that can reach a database is named here, in one
 * of three lists. A new one fails this test until someone decides which it is:
 * a script that writes test or measurement rows takes the drill guard as its
 * first import, and only an operator tool made for the person's own install
 * may run against it.
 */

const dir = __dirname;

/** Writes fixtures or measurement rows: `import './drill-guard';` first (a temporary copy, or the database RENASKI_DRILL_DATABASE names). */
const GUARDED = new Set([
  'approval-drill.ts',
  'bigint-drill.ts',
  'db-parity-drill.ts',
  'discover-drill.ts',
  'first-run-drill.ts',
  'manual-company-drill.ts',
  'restore-drill.ts',
  'restore-forward-drill.ts',
  'source-catalog-drill.ts',
]);

/** Hand-run measurements that store comparisons, briefs and packs and spend AI: `import './measure-guard';` first (ADR 1077). */
const MEASURE_GUARDED = new Set(['churn-once.ts', 'match-matrix-once.ts', 'match-variance-once.ts', 'pack-dry-once.ts', 'verify-brief-once.ts']);

/** Guarded in code by smoke-guard.ts before its first fixture (and held to it by smoke-guard.test.ts). */
const SMOKE_GUARDED = new Set(['route-smoke.ts']);

/** Operator tools for the person's own install: they read it, or change it on purpose, and write no test rows. */
const OWN_INSTALL_TOOLS = new Set([
  'ai-spend-report.ts',
  'backfill-apply-link-flags.ts',
  'backfill-descriptions.ts',
  'backfill-fingerprints.ts',
  'backfill-locations.ts',
  'backup.ts',
  'classify-variance-once.ts',
  'cleanup-once.ts',
  'data.ts',
  'db-import.ts',
  'debrief-diagnostic-once.ts',
  'desktop-build.ts',
  'digest-once.ts',
  'discovery-once.ts',
  'fetch-once.ts',
  'health-check.ts',
  'hn-once.ts',
  'keyword-audit.ts',
  'link-duplicates.ts',
  'migration-state.ts',
  'pack-once.ts',
  'prefilter-variance-once.ts',
  'priority-rules-dryrun.ts',
  'reanchor-matches.ts',
  'refetch-descriptions.ts',
  'reprimary-matches.ts',
  'rescan-resumes.ts',
  'rescore-screenings.ts',
  'resume-bench-once.ts',
  'screen-bench-once.ts',
  'stale-once.ts',
  'test-telegram.ts',
]);

/** Anything that loads the configuration, a Prisma client or a module that holds one. */
const REACHES_DATABASE =
  /from '\.\.\/(config|db|db-client|env-load|settings)'|generated\/prisma|newPrismaClient|from '\.\.\/[a-z-]+\/store'|from '\.\.\/web\/app'|from '\.\.\/jobs\/|from '\.\.\/resume\/(match|store|scan)'|from '\.\.\/pack\/prepare'/;

const scripts = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('every script that can reach a database is classified (incident 2026-12-20)', () => {
  it('the lists do not overlap', () => {
    for (const f of [...GUARDED, ...MEASURE_GUARDED]) {
      assert.equal(SMOKE_GUARDED.has(f) || OWN_INSTALL_TOOLS.has(f), false, f);
    }
    for (const f of SMOKE_GUARDED) assert.equal(OWN_INSTALL_TOOLS.has(f), false, f);
  });

  it('every listed file exists', () => {
    for (const f of [...GUARDED, ...MEASURE_GUARDED, ...SMOKE_GUARDED, ...OWN_INSTALL_TOOLS]) assert.ok(scripts.includes(f), `${f} is listed but not in src/scripts`);
  });

  for (const file of scripts) {
    const text = readFileSync(path.join(dir, file), 'utf8');
    if (!REACHES_DATABASE.test(text)) continue;
    it(file, () => {
      const known = GUARDED.has(file) || MEASURE_GUARDED.has(file) || SMOKE_GUARDED.has(file) || OWN_INSTALL_TOOLS.has(file);
      assert.ok(
        known,
        `${file} can reach a database but is not classified: if it writes test or measurement rows, make "import './drill-guard';" its first import and list it in GUARDED; if it is a tool for the person's own install, list it in OWN_INSTALL_TOOLS`,
      );
      if (GUARDED.has(file)) {
        const first = text.split('\n').find((l) => /^import /.test(l)) ?? '';
        assert.match(first, /^import '\.\/drill-guard';/, `${file}: the drill guard must be the first import, before anything that opens the database`);
      }
      if (MEASURE_GUARDED.has(file)) {
        const first = text.split('\n').find((l) => /^import /.test(l)) ?? '';
        assert.match(first, /^import '\.\/measure-guard';/, `${file}: the measurement guard must be the first import, before anything that opens the database`);
      }
      if (SMOKE_GUARDED.has(file)) {
        assert.match(text, /assertDisposableDatabase\(\{.*installPorts: installPorts\(\)/, `${file}: the smoke guard must be asked, with the install ports, before any fixture`);
        // The server's own answers, then the network guard, then the first fixture (ADR 1077).
        assert.match(text.split('\n').find((l) => /^import /.test(l)) ?? '', /^import '\.\.\/isolation\/guard-now';/, `${file}: the network guard is the first import`);
        assert.match(text, /await assertDisposableIdentity\(config\.DATABASE_URL, smokeIdentityMode\(process\.env\), process\.env\);\n\s*if \(!networkGuardInstalled\(\)\)[^\n]*\n\s*const f = await fixtures\(\);/, `${file}: the server's identity, then the guard's presence, before any fixture`);
      }
    });
  }
});
