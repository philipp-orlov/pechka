#!/bin/bash
# Runs pechka's JavaScript, serve and compile tests on macOS. bin/timeout stands in for GNU timeout.
P="$(cd "$(dirname "$0")/../.." && pwd)"
B="$(cd "$P/../build" && pwd)"
export PATH="$P/tests/scripts/bin:$PATH"
cd "$P"
sh tests/run_js_tests.sh "$B/pechka-mac/pechka" "$@"
sh tests/run_serve_test.sh "$B/pechka-mac/pechka"
bash tests/run_compile_test.sh "$B/pechka-mac/pechka"
