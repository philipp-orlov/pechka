#!/bin/bash
# Runs pechka's JavaScript, serve and compile tests on Windows, from Git Bash.
. "$(dirname "$0")/win_env.sh"
cd "$P"
sh tests/run_js_tests.sh "$B/pechka-win64/pechka.exe"
sh tests/run_serve_test.sh "$B/pechka-win64/pechka.exe"
bash tests/run_compile_test.sh "$B/pechka-win64/pechka.exe"
