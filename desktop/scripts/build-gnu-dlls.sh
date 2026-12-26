#!/usr/bin/env bash
# Builds libiconv-2.dll and libintl-9.dll for the Windows Postgres bundle from GNU's
# own release tarballs, so the corresponding source of the two LGPL libraries
# Renaski ships is known (third-party/windows/record.json: libiconv-provenance,
# libintl-provenance). EDB's copies were built with GNU binutils against the
# universal C runtime (linker 2.44, api-ms-win-crt imports); this builds them
# the same way, with mingw-w64's UCRT toolchain, on Linux.
#
# Every tarball is held to the SHA-256 below and to its GNU signature. Nothing
# is installed on the machine beyond the output folder. Usage:
#   desktop/scripts/build-gnu-dlls.sh <output folder>
set -euo pipefail

OUT=$(realpath -m "${1:?usage: build-gnu-dlls.sh <output folder>}")
HOST=x86_64-w64-mingw32ucrt

LIBICONV=libiconv-1.19.1
LIBICONV_SHA256=9a06844846d664d7122161700c10a64480d7c7bcead3091925a785b38c91edab
GETTEXT=gettext-1.0
GETTEXT_SHA256=85d99b79c981a404874c02e0342176cf75c7698e2b51fe41031cf6526d974f1a

# Postgres asks libintl-9.dll for these, and nothing else (postgres.exe, initdb.exe, pg_ctl.exe import tables).
INTL_EXPORTS='libintl_bind_textdomain_codeset libintl_bindtextdomain libintl_dgettext libintl_dngettext libintl_gettext libintl_ngettext libintl_textdomain'
# libiconv-2.dll is loaded by libintl alone.
ICONV_EXPORTS='libiconv libiconv_open libiconv_close'

command -v "$HOST-gcc" >/dev/null || { echo "no $HOST-gcc: install the gcc-mingw-w64-ucrt64 package" >&2; exit 2; }
command -v gpg >/dev/null || { echo 'no gpg' >&2; exit 2; }

# The signer both releases carry (GNU's keyring holds many; only this key is accepted).
SIGNER=E0FFBD975397F77A32AB76ECB6301D9E1BBEAC08

# A fixed folder, because the install prefix is written into libintl (its default
# catalog folder): a random temporary path would make every build differ.
WORK=/tmp/renaski-gnu-build
rm -rf "$WORK"
trap 'rm -rf "$WORK"' EXIT
PREFIX="$WORK/prefix"
mkdir -p "$OUT" "$PREFIX"
cd "$WORK"

fetch() { # name dir sha256
  curl -sSfLO "https://ftp.gnu.org/gnu/$2/$1.tar.gz"
  curl -sSfLO "https://ftp.gnu.org/gnu/$2/$1.tar.gz.sig"
  echo "$3  $1.tar.gz" | sha256sum -c -
  local status; status=$(gpg --batch --status-fd 1 --no-default-keyring --keyring "$WORK/gnu-keyring.gpg" --verify "$1.tar.gz.sig" "$1.tar.gz" 2>/dev/null)
  grep -qE "^\[GNUPG:\] VALIDSIG $SIGNER " <<<"$status" || { echo "$1.tar.gz is not signed by $SIGNER" >&2; exit 1; }
  grep -E '^\[GNUPG:\] (GOODSIG|VALIDSIG)' <<<"$status" >> "$OUT/signatures.txt"
  tar -xzf "$1.tar.gz"
}

curl -sSfL -o gnu-keyring.gpg https://ftp.gnu.org/gnu/gnu-keyring.gpg
fetch "$LIBICONV" libiconv "$LIBICONV_SHA256"
fetch "$GETTEXT" gettext "$GETTEXT_SHA256"

# No time stamp in the PE header, and libgcc linked in: the DLLs import only Windows.
export LDFLAGS='-static-libgcc -Wl,--no-insert-timestamp'
export CFLAGS='-O2'
export SOURCE_DATE_EPOCH=1767225600

(cd "$LIBICONV" && ./configure --host="$HOST" --prefix="$PREFIX" --enable-shared --disable-static --disable-nls && make -j"$(nproc)" && make install) > "$OUT/libiconv-build.log" 2>&1 || { tail -40 "$OUT/libiconv-build.log"; exit 1; }
(cd "$GETTEXT/gettext-runtime" && ./configure --host="$HOST" --prefix="$PREFIX" --enable-shared --disable-static --disable-java --disable-csharp --disable-libasprintf --disable-openmp --with-libiconv-prefix="$PREFIX" && make -j"$(nproc)" && make -C intl install) > "$OUT/gettext-build.log" 2>&1 || { tail -40 "$OUT/gettext-build.log"; exit 1; }

cp "$PREFIX/bin/libiconv-2.dll" "$OUT/libiconv-2.dll"
INTL=$(ls "$PREFIX"/bin/libintl-*.dll)
# EDB's Postgres names the library libintl-9.dll; the functions it asks for are gettext's stable API.
cp "$INTL" "$OUT/libintl-9.dll"

check() { # dll allowed-imports exports
  local dump; dump=$("$HOST-objdump" -p "$OUT/$1")
  local bad; bad=$(echo "$dump" | sed -n 's/^\s*DLL Name: //p' | grep -viE "$2" || true)
  [ -z "$bad" ] || { echo "$1 imports what Windows and the bundle do not carry: $bad" >&2; exit 1; }
  for f in $3; do grep -E "\s$f$" <<<"$dump" >/dev/null || { echo "$1 does not export $f" >&2; exit 1; }; done
  echo "$dump" | sed -n 's/^\s*DLL Name: //p' | sort -u | sed "s/^/$1 imports /" >> "$OUT/imports.txt"
}
check libiconv-2.dll '^(kernel32|api-ms-win-crt-[a-z0-9-]+)\.dll$' "$ICONV_EXPORTS"
check libintl-9.dll '^(kernel32|advapi32|libiconv-2|api-ms-win-crt-[a-z0-9-]+)\.dll$' "$INTL_EXPORTS"

{
  echo "libiconv: $LIBICONV.tar.gz sha256 $LIBICONV_SHA256 https://ftp.gnu.org/gnu/libiconv/$LIBICONV.tar.gz"
  echo "libintl: $GETTEXT.tar.gz sha256 $GETTEXT_SHA256 https://ftp.gnu.org/gnu/gettext/$GETTEXT.tar.gz (gettext-runtime/intl)"
  echo "toolchain: $("$HOST-gcc" --version | head -1); $("$HOST-ld" --version | head -1)"
  if command -v dpkg-query >/dev/null; then dpkg-query -W -f='package: ${Package} ${Version}\n' gcc-mingw-w64-ucrt64 gcc-mingw-w64-base binutils-mingw-w64-ucrt64 mingw-w64-ucrt64-dev mingw-w64-common make; fi
  echo "flags: CFLAGS=$CFLAGS LDFLAGS=$LDFLAGS"
} > "$OUT/BUILD-INFO.txt"
(cd "$OUT" && sha256sum libiconv-2.dll libintl-9.dll > SHA256SUMS && cat SHA256SUMS imports.txt BUILD-INFO.txt)
