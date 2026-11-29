#!/bin/sh
# Bun.serve under load: requests per second, peak resident size and CPU time of each runtime on three servers.
# usage: bench/serve/run.sh path/to/pechka path/to/bun [connections] [server cpus] [load cpus]
# The server and the load generator run on separate cpus (taskset lists; the defaults suit a 20-core machine).
P=$(realpath "$1"); B=$(realpath "$2"); C=${3:-32}; SCPU=${4:-15-19}; LCPU=${5:-0-14}
D=$(cd "$(dirname "$0")" && pwd)
LOAD=${LOAD:-$D/../../build/load}
[ -x "$LOAD" ] || c++ -O2 -pthread -o "$LOAD" "$D/../load.cpp" || exit 1
port=3700
printf '%-8s %-8s %12s %8s %10s\n' server runtime requests/s MB cpu_s
for s in hello json static; do
    for r in pechka bun; do
        bin=$P; [ "$r" = bun ] && bin=$B
        port=$((port + 1))
        PORT=$port taskset -c "$SCPU" "$bin" "$D/$s.mjs" &
        pid=$!
        sleep 0.6
        out=$(taskset -c "$LCPU" "$LOAD" $port / "$C" 3)
        rss=$(awk '/VmHWM/ { print int($2 / 1024) }' /proc/$pid/status)
        cpu=$(awk '{ printf "%.1f", ($14 + $15) / 100 }' /proc/$pid/stat)
        kill $pid; wait $pid 2>/dev/null
        printf '%-8s %-8s %12s %8s %10s\n' $s $r "${out%% *}" "$rss" "$cpu"
    done
done
