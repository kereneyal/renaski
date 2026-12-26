#!/usr/bin/env bash
# pg_dump of exactly one PostgreSQL version, built from PostgreSQL's own source
# release (CI's migration runner drill compares `pg_dump --schema-only` text, so
# the client must be the bundled server's major.minor; the bundle ships none).
# The tarball is held to the checksum pinned below before anything is built. A
# new bundled version stops here until its checksum is added, from
# https://ftp.postgresql.org/pub/source/v<version>/postgresql-<version>.tar.bz2.sha256
#
#   scripts/ci-pg-dump.sh <version> <empty install folder>
#
# Builds only libpq and pg_dump (with pg_restore and pg_dumpall), no server.
set -euo pipefail

version="${1:-}"
dest="${2:-}"
if [ -z "$version" ] || [ -z "$dest" ]; then echo "usage: $0 <version> <install folder>" >&2; exit 2; fi

case "$version" in
  16.16) sha256=9d5cd8633043b75740d5d59749c6b7365e6aeb53c47098b1a5e80bb18f87881a ;;
  *) echo "no pinned source checksum for PostgreSQL $version: add it to $0" >&2; exit 1 ;;
esac

if [ -e "$dest" ] && [ -n "$(ls -A "$dest" 2>/dev/null)" ]; then echo "refused: $dest is not empty" >&2; exit 1; fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tarball="$work/postgresql-$version.tar.bz2"
curl -fsSL -o "$tarball" "https://ftp.postgresql.org/pub/source/v$version/postgresql-$version.tar.bz2"

if command -v sha256sum > /dev/null; then got=$(sha256sum "$tarball" | cut -d' ' -f1); else got=$(shasum -a 256 "$tarball" | cut -d' ' -f1); fi
if [ "$got" != "$sha256" ]; then echo "refused: the source's sha256 is $got, the pinned one $sha256" >&2; exit 1; fi
echo "source: postgresql-$version.tar.bz2, sha256 $got (matches the pin)"

tar -xjf "$tarball" -C "$work"
cd "$work/postgresql-$version"
jobs=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
if ! ./configure --prefix="$dest" --without-readline --without-icu --without-zlib --without-zstd --without-lz4 \
     --without-openssl --without-gssapi --without-ldap > "$work/configure.log" 2>&1; then
  tail -40 "$work/configure.log" >&2
  exit 1
fi
make -s -C src/backend generated-headers
# The libraries first, one after another: pg_dump's own make asks for several of
# them at once, and two of those ask for src/common together, which races under -j.
for dir in src/port src/common src/interfaces/libpq src/fe_utils; do make -s -j"$jobs" -C "$dir"; done
make -s -j"$jobs" -C src/bin/pg_dump
make -s -C src/bin/pg_dump install
make -s -C src/interfaces/libpq install
"$dest/bin/pg_dump" --version
