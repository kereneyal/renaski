#!/usr/bin/env bash
# Docker startup smoke (ADR 1071). Runs the image built from this checkout against a
# throwaway PostgreSQL 16 on a throwaway network and volume, and proves:
#   1. a start on an EMPTY database applies every migration through the runner, every
#      ledger row is finished, nothing is logged as failed, and the web answers /health;
#   2. stopping the app and starting it again on the same volume applies nothing new,
#      keeps the data written before, and is ready again;
#   3. a migration that fails stops the start: the worker exits non-zero, the failed file
#      leaves no partial table, and its ledger row stays unfinished.
# Credentials are synthetic and generated here; nothing printed is a secret.
# Everything this script creates is removed on exit, success or failure.
#
#   scripts/docker-smoke.sh <image>
set -euo pipefail

IMAGE="${1:?usage: scripts/docker-smoke.sh <image>}"
RUN="smoke$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
NET="$RUN-net"
VOL="$RUN-pg"
PG="$RUN-pg"
APP="$RUN-app"
WEB="$RUN-web"
PW="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
DB="renaski_smoke"
USER_PG="smoke"
DATABASE_URL="postgresql://$USER_PG:$PW@$PG:5432/$DB"
WORK="$(mktemp -d)"
MIGRATIONS_OVERLAY=""
EXPECTED_MIGRATIONS="$(ls -1 "$(dirname "$0")/../prisma/migrations" | grep -c '^[0-9]' || true)"

log() { printf '[smoke] %s\n' "$*"; }
fail() { printf '[smoke] FAIL: %s\n' "$*" >&2; exit 1; }

cleanup() {
  set +e
  docker rm -f "$WEB" "$APP" "$PG" >/dev/null 2>&1
  docker network rm "$NET" >/dev/null 2>&1
  docker volume rm "$VOL" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

sql() { # sql <statement>: one value, from the database container, never echoing the password
  docker exec -e PGPASSWORD="$PW" "$PG" psql -v ON_ERROR_STOP=1 -U "$USER_PG" -d "$DB" -tAc "$1" \
    || { printf '[smoke] FAIL: a database query failed\n' >&2; exit 1; }
}

wait_for() { # wait_for <seconds> <command...>
  local deadline=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -ge "$deadline" ] && return 1
    sleep 2
  done
}

worker_ready() { docker exec "$APP" node dist/scripts/health-check.js worker; }
web_ready() { curl -fsS -m 3 "http://127.0.0.1:${WEB_PORT}/health" | grep -q '"db":"up"'; }

start_app() { # start_app <name> [extra docker run args...]
  local name="$1"; shift
  docker run -d --name "$name" --network "$NET" \
    -e DATABASE_URL="$DATABASE_URL" -e NODE_ENV=production -e LOG_LEVEL=info \
    -e HEARTBEAT_FILE=/tmp/applypack-worker.heartbeat \
    "$@" "$IMAGE" >/dev/null
}

start_web() {
  docker run -d --name "$WEB" --network "$NET" -p "127.0.0.1::4747" \
    -e DATABASE_URL="$DATABASE_URL" -e NODE_ENV=production -e LOG_LEVEL=info \
    -e WEB_HOST=0.0.0.0 -e HEARTBEAT_FILE=/tmp/applypack-web.heartbeat \
    --entrypoint node "$IMAGE" dist/web/server.js >/dev/null
  WEB_PORT="$(docker port "$WEB" 4747/tcp | head -1 | sed 's/.*://')"
  wait_for 120 web_ready || { docker logs "$WEB" 2>&1 | tail -20; fail "the web did not answer /health"; }
}

log "image $IMAGE; expected migrations in the image: $EXPECTED_MIGRATIONS"
docker network create "$NET" >/dev/null
docker volume create "$VOL" >/dev/null
docker run -d --name "$PG" --network "$NET" -v "$VOL:/var/lib/postgresql/data" \
  -e POSTGRES_USER="$USER_PG" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB="$DB" postgres:16-alpine >/dev/null
wait_for 120 docker exec "$PG" pg_isready -U "$USER_PG" -d "$DB" || fail "the database did not start"

# 1. Empty database: the worker applies every migration through the runner, then serves.
start_app "$APP"
wait_for 300 worker_ready || { docker logs "$APP" 2>&1 | tail -40; fail "the worker never became ready on an empty database"; }
LOGS="$(docker logs "$APP" 2>&1)"
grep -q 'applying migrations with the runner' <<<"$LOGS" || fail "the start did not apply through the migration runner"
grep -q 'schema up to date (migration runner)' <<<"$LOGS" || fail "the runner did not report the schema up to date"
! grep -Eq 'migrate deploy|db push|schema engine' <<<"$LOGS" || fail "a start logged a Prisma CLI path"
TOTAL="$(sql 'SELECT count(*) FROM _prisma_migrations')"
FINISHED="$(sql 'SELECT count(finished_at) FROM _prisma_migrations')"
FAILED="$(sql 'SELECT count(*) FROM _prisma_migrations WHERE logs IS NOT NULL OR finished_at IS NULL OR rolled_back_at IS NOT NULL')"
[ "$TOTAL" = "$EXPECTED_MIGRATIONS" ] || fail "ledger has $TOTAL rows, the image carries $EXPECTED_MIGRATIONS"
[ "$FINISHED" = "$TOTAL" ] || fail "$FINISHED of $TOTAL ledger rows are finished"
[ "$FAILED" = "0" ] || fail "$FAILED ledger rows are failed, interrupted or rolled back"
log "empty database: $TOTAL migrations applied, all finished, runner used"

start_web
log "web /health: db up"
# The boot writes a default search profile on an empty database (init.ts:bootstrapDefaultProfile): a row that must survive a restart.
PROFILES_BEFORE="$(sql 'SELECT count(*) FROM profile')"
[ "$PROFILES_BEFORE" -gt 0 ] || fail "the boot wrote no default profile"

# 2. Restart on the same volume: nothing new applied, data kept, ready again.
docker rm -f "$WEB" "$APP" >/dev/null
docker run -d --name "$APP" --network "$NET" \
  -e DATABASE_URL="$DATABASE_URL" -e NODE_ENV=production -e LOG_LEVEL=info \
  -e HEARTBEAT_FILE=/tmp/applypack-worker.heartbeat "$IMAGE" >/dev/null
wait_for 300 worker_ready || { docker logs "$APP" 2>&1 | tail -40; fail "the worker did not come back after restart"; }
RESTART_LOGS="$(docker logs "$APP" 2>&1)" || fail "docker logs failed after the restart"
grep -q 'schema up to date (migration runner)' <<<"$RESTART_LOGS" || fail "restart did not report the schema up to date"
[ "$(sql 'SELECT count(*) FROM _prisma_migrations')" = "$TOTAL" ] || fail "restart added migrations"
[ "$(sql 'SELECT count(*) FROM profile')" = "$PROFILES_BEFORE" ] || fail "data written before the restart changed"
start_web
log "restart on the same volume: nothing applied, data kept, ready"

# 3. A failing migration stops the start: no partial schema, no continued start.
docker rm -f "$WEB" "$APP" >/dev/null
MIGRATIONS_OVERLAY="$WORK/migrations"
cp -R "$(dirname "$0")/../prisma/migrations" "$MIGRATIONS_OVERLAY"
FAIL_NAME="29990101000000_smoke_fails"
mkdir -p "$MIGRATIONS_OVERLAY/$FAIL_NAME"
printf 'CREATE TABLE "smoke_partial" ("id" INTEGER);\nSELECT 1 / 0;\n' > "$MIGRATIONS_OVERLAY/$FAIL_NAME/migration.sql"
docker run -d --name "$APP" --network "$NET" \
  -e DATABASE_URL="$DATABASE_URL" -e NODE_ENV=production -e LOG_LEVEL=info \
  -e HEARTBEAT_FILE=/tmp/applypack-worker.heartbeat \
  -v "$MIGRATIONS_OVERLAY:/app/prisma/migrations:ro" "$IMAGE" >/dev/null
CODE="$(docker wait "$APP")"
[ "$CODE" != "0" ] || fail "a failing migration let the start exit 0"
[ "$(sql "SELECT to_regclass('public.smoke_partial') IS NULL")" = "t" ] || fail "a partial table was left by the failed migration"
[ "$(sql "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '$FAIL_NAME' AND finished_at IS NULL")" = "1" ] || fail "the failed migration is not recorded as unfinished"
[ "$(sql 'SELECT count(*) FROM _prisma_migrations')" = "$((TOTAL + 1))" ] || fail "the ledger did not record exactly one new, failed row"
FAILED_LOGS="$(docker logs "$APP" 2>&1)" || fail "docker logs failed after the failing migration"
grep -q 'fatal: startup failed' <<<"$FAILED_LOGS" || fail "the start did not stop with the fatal startup message"
log "failing migration: the start exited $CODE, no partial table, the file is recorded unfinished"

log "PASS: empty database, restart on the same volume, and a failing migration stopping the start"
