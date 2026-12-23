#!/bin/bash
# The release build with profile-guided optimization of libscript (GCC): release_pgo.sh BUILD_DIR [cmake options].
# It builds twice in BUILD_DIR. The first pechka runs libscript's training programs, and the second is built with what they
# showed.
set -e
P="$(cd "$(dirname "$0")/../.." && pwd)"
B="${1:?usage: release_pgo.sh BUILD_DIR [cmake options]}"
shift
J="$(getconf _NPROCESSORS_ONLN)"
cmake -S "$P" -B "$B" -DCMAKE_BUILD_TYPE=Release -DSCRIPT_PGO=generate -DCMAKE_EXE_LINKER_FLAGS=-fprofile-generate "$@"
cmake --build "$B" -j "$J" --target pechka
find "$B" -name '*.gcda' -delete  # what the build itself ran (the images)
for f in "$P"/deps/libscript/bench/kernels/js/*.js "$P"/deps/libscript/bench/train/js/*.js; do
    "$B/pechka" "$f" > /dev/null
done
[ -n "$(find "$B" -name '*.gcda' -print -quit)" ] || { echo "release_pgo.sh: the training wrote no profile" >&2; exit 1; }
cmake -S "$P" -B "$B" -DSCRIPT_PGO=use -DCMAKE_EXE_LINKER_FLAGS= "$@"
cmake --build "$B" -j "$J"
