#!/bin/bash
# The release build with profile-guided optimization of libscript (GCC): release_pgo.sh BUILD_DIR [cmake options].
# It builds twice in BUILD_DIR. The first pechka runs libscript's training programs and the programs of tests/js, and the
# second is built with what they showed. Those of tests/js run once and briefly, as most programs do: they show how code is
# loaded, parsed and compiled. Their results are not looked at here (tests/run_js_tests.sh does that).
set -e
P="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "${1:?usage: release_pgo.sh BUILD_DIR [cmake options]}"
B="$(cd "$1" && pwd)"
shift
J="$(getconf _NPROCESSORS_ONLN)"
cmake -S "$P" -B "$B" -DCMAKE_BUILD_TYPE=Release -DSCRIPT_PGO=generate -DCMAKE_EXE_LINKER_FLAGS=-fprofile-generate "$@"
cmake --build "$B" -j "$J" --target pechka
find "$B" -name '*.gcda' -delete  # what the build itself ran (the images)
for f in "$P"/deps/libscript/bench/kernels/js/*.js "$P"/deps/libscript/bench/train/js/*.js; do
    "$B/pechka" "$f" > /dev/null
done
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
for f in "$P"/tests/js/*.js "$P"/tests/js/*.mjs "$P"/tests/js/*.ts; do
    (cd "$T" && TMPDIR="$T" timeout 30 "$B/pechka" "$f" > /dev/null 2>&1) || true
done
[ -n "$(find "$B" -name '*.gcda' -print -quit)" ] || { echo "release_pgo.sh: the training wrote no profile" >&2; exit 1; }
cmake -S "$P" -B "$B" -DSCRIPT_PGO=use -DCMAKE_EXE_LINKER_FLAGS= "$@"
cmake --build "$B" -j "$J"
