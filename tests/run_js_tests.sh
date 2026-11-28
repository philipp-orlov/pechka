#!/bin/sh
# Run every tests/js/*.js (and .cjs, .mjs, .ts, .jsx, .tsx) with pechka and compare its output with the .out file next to it.
# usage: tests/run_js_tests.sh path/to/pechka
PECHKA=$(realpath "$1")
cd "$(dirname "$0")/js" || exit 1
fail=0
n=0
for t in *.js *.cjs *.mjs *.ts *.jsx *.tsx; do
    [ -f "$t" ] || continue
    expected="${t%.*}.out"
    [ -f "$expected" ] || continue
    n=$((n + 1))
    actual=$(timeout 60 "$PECHKA" "$t" 2>&1; echo "exit $?")
    if [ "$actual" != "$(cat "$expected")" ]; then
        echo "FAIL $t"
        printf '%s\n' "$actual" | diff "$expected" - | head -20
        fail=$((fail + 1))
    fi
done
# pechka test over tests/bun_test (timings left out).
n=$((n + 1))
actual=$(cd ../bun_test && "$PECHKA" test 2>&1 | sed -E 's/ \[[0-9.]+ms\]//'; echo "exit $?")
if [ "$actual" != "$(cat ../bun_test/expected.out)" ]; then
    echo "FAIL pechka test"
    printf '%s\n' "$actual" | diff ../bun_test/expected.out - | head -20
    fail=$((fail + 1))
fi
echo "$((n - fail))/$n passed"
[ "$fail" -eq 0 ]
