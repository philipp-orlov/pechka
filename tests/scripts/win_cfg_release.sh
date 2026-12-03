#!/bin/bash
# Configures the Windows release build of pechka in build/pechka-win64. Run win_deps.sh one time before.
set -e
. "$(dirname "$0")/win_env.sh"
D="$(cygpath -m "$D")"
vc cmake -G Ninja -S "$D/pechka" -B "$D/build/pechka-win64" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl -DCMAKE_LINKER=lld-link -DCMAKE_AR=llvm-lib \
  -DPECHKA_SCRIPT_DIR="$D/libscript" -DPECHKA_CORE_DIR="$D/libcore" -DPECHKA_HTTP_DIR="$D/libhttp" -DPECHKA_SQL_DIR="$D/libsql" -DPECHKA_NOSQL_DIR="$D/libnosql" \
  -DCMAKE_PREFIX_PATH="$D/build/winprefix-mt" "$@"
