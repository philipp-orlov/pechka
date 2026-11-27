#!/bin/sh
# Run each probe with the given runtime (the libscript tool or pechka): one line per probe.
# usage: compat/probe/run.sh path/to/runtime
R=$(realpath "$1")
cd "$(dirname "$0")" || exit 1
for f in *.js; do
    out=$(timeout 10 "$R" "$f" 2>&1 | grep -E '^(PASS|FAIL|SKIP)' | head -1)
    [ -n "$out" ] || out="FAIL ${f%.js}: $(timeout 10 "$R" "$f" 2>&1 | head -1 | cut -c1-120)"
    echo "$out"
done
