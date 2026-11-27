#!/bin/sh
# Run every tests/js/*.js with pechka and compare its output with the .out file next to it.
# usage: tests/run_js_tests.sh path/to/pechka
PECHKA=$(realpath "$1")
cd "$(dirname "$0")/js" || exit 1
fail=0
n=0
for t in *.js *.mjs *.ts; do
    [ -f "$t" ] || continue
    expected="${t%.*}.out"
    [ -f "$expected" ] || continue
    n=$((n + 1))
    actual=$("$PECHKA" "$t" 2>&1; echo "exit $?")
    if [ "$actual" != "$(cat "$expected")" ]; then
        echo "FAIL $t"
        printf '%s\n' "$actual" | diff "$expected" - | head -20
        fail=$((fail + 1))
    fi
done
echo "$((n - fail))/$n passed"
[ "$fail" -eq 0 ]
