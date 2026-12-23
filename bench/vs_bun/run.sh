#!/bin/sh
# Run each benchmark with pechka and with Bun: best wall time and its peak resident size over N runs.
# usage: bench/vs_bun/run.sh path/to/pechka path/to/bun [runs]
P=$(realpath "$1"); B=$(realpath "$2"); N=${3:-3}
cd "$(dirname "$0")" || exit 1
best() {
    python3 - "$N" "$@" <<'END'
import os, subprocess, sys, time
runs = []
for _ in range(int(sys.argv[1])):
    start = time.perf_counter()
    p = subprocess.Popen(sys.argv[2:], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    _, status, usage = os.wait4(p.pid, 0)
    p.returncode = 0
    if status:
        sys.exit("it failed: " + " ".join(sys.argv[2:]))
    runs.append((round((time.perf_counter() - start) * 1000), usage.ru_maxrss >> (20 if sys.platform == "darwin" else 10)))
print(*min(runs))
END
}
printf '%-16s %10s %10s %10s %10s\n' bench pechka_ms bun_ms pechka_MB bun_MB
for f in *.mjs; do
    a=$(best "$P" "$f"); b=$(best "$B" "$f")
    printf '%-16s %10s %10s %10s %10s\n' "${f%.mjs}" "${a% *}" "${b% *}" "${a#* }" "${b#* }"
done
