#!/bin/bash
# Configures the Windows release build of pechka in build/pechka-win64. Run win_deps.sh one time before.
# The libraries are the git submodules in deps/: run "git submodule update --init" one time before.
set -e
. "$(dirname "$0")/win_env.sh"
vc cmake -G Ninja -S "$(cygpath -m "$P")" -B "$(cygpath -m "$B")/pechka-win64" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl -DCMAKE_LINKER=lld-link -DCMAKE_AR=llvm-lib \
  -DCMAKE_PREFIX_PATH="$(cygpath -m "$B")/winprefix-mt" "$@"
