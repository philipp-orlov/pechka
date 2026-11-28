#!/bin/sh
# Run each benchmark with pechka and with Bun: best wall time and its peak resident size over N runs.
# usage: bench/vs_bun/run.sh path/to/pechka path/to/bun [runs]
P=$(realpath "$1"); B=$(realpath "$2"); N=${3:-3}
cd "$(dirname "$0")" || exit 1
best() {
    bestT=""; bestM=""
    for i in $(seq "$N"); do
        t0=$(date +%s%N)
        /usr/bin/time -o "$TMPF" -f "%M" "$@" > /dev/null 2>&1
        t=$(( ($(date +%s%N) - t0) / 1000000 )); m=$(tail -1 "$TMPF")
        if [ -z "$bestT" ] || [ "$t" -lt "$bestT" ]; then bestT=$t; bestM=$m; fi
    done
    echo "$bestT $bestM"
}
TMPF=$(mktemp)
printf '%-16s %10s %10s %10s %10s\n' bench pechka_ms bun_ms pechka_MB bun_MB
for f in *.mjs; do
    a=$(best "$P" "$f"); b=$(best "$B" "$f")
    printf '%-16s %10s %10s %10d %10d\n' "${f%.mjs}" "${a% *}" "${b% *}" $(( ${a#* } / 1024 )) $(( ${b#* } / 1024 ))
done
rm -f "$TMPF"
