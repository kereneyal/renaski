#!/usr/bin/env bash
# `npm run ci:local [-- --base <ref>]`: the required CI job's checks on this
# machine, before a push (ADR 1080, docs/ci-budget.md). A thread records its
# result in the pull request before asking CI for a run.
#
# Every database step goes through the disposable harnesses of ADR 1077
# (`test:db` and `smoke:disposable` make, prove and delete their own cluster).
# Nothing here reads DATABASE_URL, a data folder or a port of an install: the
# live install is never touched. The migration runner drill needs a pinned
# pg_dump and its own throwaway cluster, so it stays in CI: this script says
# when the change is one the drill guards.
set -euo pipefail

base="origin/main"
if [ "${1:-}" = "--base" ] && [ -n "${2:-}" ]; then base="$2"; fi

# Never let a stray variable point the harnesses at an install's database.
unset DATABASE_URL APPLYPACK_DATA_DIR RENASKI_DRILL_DATABASE

started=$(date +%s)
step() { printf '\n== %s\n' "$1"; }

step "audit (production dependencies)"; npm audit --omit=dev --audit-level=high
step "secret scan"; npm run -s secrets:scan
step "prisma validate + format check"; npx prisma validate && npx prisma format --check
step "type check"; npm run -s lint:types
step "desktop shell type check"
# Its own install, as CI makes it; the Electron binary is not needed to type-check.
[ -d desktop/node_modules ] || ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --prefix desktop --no-audit --no-fund
npm run -s --prefix desktop typecheck
step "unit tests"; npm test
step "database tests (disposable cluster)"; npm run -s test:db
step "unused exports"; npm run -s exports:audit
step "stylesheet"; npm run -s css && git diff --exit-code src/web/public/tailwind.css
step "build"; npm run -s build
step "route smoke (disposable cluster)"; npm run -s smoke:disposable

step "does the change touch what the migration drill guards?"
merge_base=$(git merge-base "$base" HEAD)
if git diff --name-only "$merge_base" | npx tsx src/scripts/migration-drill-scope.ts | grep -q 'run=true'; then
  echo "yes: CI runs the migration runner drill on this pull request"
else
  echo "no"
fi

printf '\nci:local passed at %s in %ss (base %s)\n' "$(git rev-parse --short HEAD)" "$(( $(date +%s) - started ))" "$base"
